package sharing

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"sync"
	"sync/atomic"
	"time"

	"github.com/OpenListTeam/OpenList/v4/internal/errs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/go-cache"
)

const VisitWindow = 30 * time.Minute

var visitStripes [64]sync.Mutex
var visitRevision atomic.Uint64
var visitRevisions = cache.NewMemCache[uint64]()
var limitedVisits = cache.NewMemCache[map[string]visitGrant]()
var unlimitedVisits = cache.NewMemCache[struct{}]()

type visitGrant struct {
	policy [sha256.Size]byte
	until  time.Time
}

func stripeFor(id string) *sync.Mutex {
	return &visitStripes[sha256.Sum256([]byte(id))[0]%byte(len(visitStripes))]
}

// UpdateVisitPolicy serializes policy changes with visit admission. A disabled,
// removed, or re-created share cannot inherit earlier cookie grants.
func UpdateVisitPolicy(id string, update func() error) error {
	stripe := stripeFor(id)
	stripe.Lock()
	defer stripe.Unlock()
	if err := update(); err != nil {
		return err
	}
	visitRevisions.Set(id, visitRevision.Add(1), cache.WithEx[uint64](2*VisitWindow))
	limitedVisits.Del(id)
	return nil
}

type visitContextKey struct{}

// Visit represents a single request. Only a successful Claim can issue a cookie
// token; neither a password nor an IP address alone proves a counted visit.
type Visit struct {
	id, pwd, ip, token string
	policy             [sha256.Size]byte
	revision           uint64
	checked            bool
}

func NewVisit(id, pwd, ip, token string) *Visit {
	return &Visit{id: id, pwd: pwd, ip: ip, token: token}
}

func (v *Visit) Context(ctx context.Context) context.Context {
	return context.WithValue(ctx, visitContextKey{}, v)
}

func checkVisit(ctx context.Context, id, pwd string) (*model.Sharing, error) {
	if v, ok := ctx.Value(visitContextKey{}).(*Visit); ok && v.id == id && v.pwd == pwd {
		return v.Check()
	}
	return NewVisit(id, pwd, "", "").Check()
}

func visitPolicy(s *model.Sharing) [sha256.Size]byte {
	expires := ""
	if s.Expires != nil {
		expires = s.Expires.UTC().Format(time.RFC3339Nano)
	}
	return sha256.Sum256([]byte(fmt.Sprintf("%q %q %q %d %q %d %d %q",
		s.Pwd, s.FilesRaw, expires, s.MaxAccessed, s.Creator.BasePath, s.CreatorId, s.Creator.Role, s.ID)))
}

func (v *Visit) stillGranted(policy [sha256.Size]byte) bool {
	if v.token == "" {
		return false
	}
	grants, ok := limitedVisits.Get(v.id)
	if !ok {
		return false
	}
	grant, ok := grants[v.token]
	return ok && time.Now().Before(grant.until) && policy == grant.policy
}

func (v *Visit) verifiedShare() (*model.Sharing, error) {
	s, err := op.GetSharingForVisit(v.id)
	if err != nil {
		return nil, err
	}
	if !s.AllowsVisits() {
		return nil, errs.InvalidSharing
	}
	if !s.Verify(v.pwd) {
		return nil, errs.WrongShareCode
	}
	return s, nil
}

func (v *Visit) Check() (*model.Sharing, error) {
	stripe := stripeFor(v.id)
	stripe.Lock()
	defer stripe.Unlock()
	s, err := v.verifiedShare()
	if err != nil {
		return nil, err
	}
	policy := visitPolicy(s)
	if s.VisitLimitReached() && !v.stillGranted(policy) {
		return nil, errs.ShareVisitLimit
	}
	v.revision, _ = visitRevisions.Get(v.id)
	v.policy, v.checked = policy, true
	return s, nil
}

// Claim is called before writing a successful response, not merely after
// password validation. A failed metadata/path lookup does not spend a visit.
// Count unlimited browsing like the old IP-based dedup; auxiliary endpoints
// that were never counted leave unlimited shares alone.
func (v *Visit) Claim(countUnlimited bool) (newToken string, err error) {
	stripe := stripeFor(v.id)
	stripe.Lock()
	defer stripe.Unlock()
	s, err := v.verifiedShare()
	if err != nil {
		return "", err
	}
	policy := visitPolicy(s)
	revision, _ := visitRevisions.Get(v.id)
	if !v.checked || v.revision != revision || v.policy != policy {
		return "", errs.InvalidSharing
	}
	if s.MaxAccessed <= 0 {
		if countUnlimited {
			// This counter is informational for unlimited shares.
			key := v.id + ":" + v.ip
			if _, ok := unlimitedVisits.Get(key); !ok {
				if changed, _ := op.IncrementSharingAccess(s); changed {
					unlimitedVisits.Set(key, struct{}{}, cache.WithEx[struct{}](VisitWindow))
				}
			}
		}
		return "", nil
	}
	if v.stillGranted(policy) {
		return "", nil
	}
	if s.VisitLimitReached() {
		return "", errs.ShareVisitLimit
	}
	var token [32]byte
	if _, err := rand.Read(token[:]); err != nil {
		return "", fmt.Errorf("could not create sharing visit: %w", err)
	}
	consumed, err := op.IncrementSharingAccess(s)
	if err != nil {
		return "", fmt.Errorf("could not count sharing visit")
	}
	if !consumed {
		// A separate process may have won the last slot or changed the share.
		current, err := v.verifiedShare()
		if err != nil {
			return "", err
		}
		if visitPolicy(current) == policy && current.VisitLimitReached() {
			return "", errs.ShareVisitLimit
		}
		return "", errs.InvalidSharing
	}
	now := time.Now()
	value := base64.RawURLEncoding.EncodeToString(token[:])
	grants, _ := limitedVisits.Get(v.id)
	if grants == nil {
		grants = make(map[string]visitGrant)
	}
	for k, g := range grants {
		if !now.Before(g.until) {
			delete(grants, k)
		}
	}
	grants[value] = visitGrant{policy, now.Add(VisitWindow)}
	limitedVisits.Set(v.id, grants, cache.WithEx[map[string]visitGrant](VisitWindow))
	return value, nil
}
