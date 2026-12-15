package handles

import (
	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/gin-gonic/gin"
	"sync"
	"time"
)

type progressScope struct {
	user    uint
	profile string
}

var changeMu sync.Mutex
var listeners = map[progressScope]map[chan struct{}]bool{}

func listenProgress(key progressScope) (chan struct{}, func()) {
	c := make(chan struct{}, 1)
	changeMu.Lock()
	if listeners[key] == nil {
		listeners[key] = map[chan struct{}]bool{}
	}
	listeners[key][c] = true
	changeMu.Unlock()
	return c, func() {
		changeMu.Lock()
		defer changeMu.Unlock()
		delete(listeners[key], c)
		if len(listeners[key]) == 0 {
			delete(listeners, key)
		}
	}
}
func notifyProgress(key progressScope) {
	changeMu.Lock()
	defer changeMu.Unlock()
	for c := range listeners[key] {
		select {
		case c <- struct{}{}:
		default:
		}
	}
}

// One bounded long poll, reauthorised on every reconnect.
func PpeelistLibraryChanges(c *gin.Context) {
	user := c.Request.Context().Value(conf.UserKey).(*model.User)
	updates, stop := listenProgress(progressScope{user.ID, activeProfileID(c)})
	defer stop()
	library := posters().Changes()
	timeout := time.NewTimer(25 * time.Second)
	defer timeout.Stop()
	var cat, pos bool
	select {
	case <-c.Request.Context().Done():
		return
	case <-timeout.C:
	case <-library:
		cat = true
	case <-updates:
		pos = true
	}
	if cat || pos {
		timer := time.NewTimer(600 * time.Millisecond)
		defer timer.Stop()
		select {
		case <-timer.C:
		case <-c.Request.Context().Done():
			return
		}
		select {
		case <-library:
			cat = true
		default:
		}
		select {
		case <-updates:
			pos = true
		default:
		}
	}
	common.SuccessResp(c, gin.H{"library": cat, "progress": pos})
}
