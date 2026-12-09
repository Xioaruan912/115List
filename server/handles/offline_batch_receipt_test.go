package handles

import (
	"errors"
	"slices"
	"testing"

	"github.com/OpenListTeam/OpenList/v4/internal/task"
)

func TestOfflineBatchReceiptStopsWithoutClaimingLanding(t *testing.T) {
	var attempts []string
	wantErr := errors.New("fixture stopped")
	got, _, code, err := submitOfflineBatch(
		[]string{" ", " fixture-share ", "fixture-task", "fixture-unknown", "", "fixture-not-attempted"},
		func(url string) (int, bool, error) {
			attempts = append(attempts, url)
			switch url {
			case "fixture-share":
				return 2, true, nil
			case "fixture-unknown":
				return 0, true, wantErr
			default:
				return 0, false, nil
			}
		},
		func(string) (task.TaskExtensionInfo, error) {
			// Some tools put a URL directly and don't create a task record.
			return nil, nil
		},
	)
	if err != wantErr || code != 502 || !slices.Equal(attempts, []string{"fixture-share", "fixture-task", "fixture-unknown"}) {
		t.Fatalf("attempts %v, error %v (%d)", attempts, err, code)
	}
	want := offlineBatchReceipt{Requested: 4, Accepted: 2, ShareLinks: 1, ShareItems: 2, Unconfirmed: 1, NotAttempted: 1}
	if got != want {
		t.Fatalf("receipt %+v, want %+v", got, want)
	}
}

func TestOfflineBatchReceiptFirstFailureDoesNotStartLaterLinks(t *testing.T) {
	var attempts int
	got, _, code, err := submitOfflineBatch(
		[]string{"fixture-first", "fixture-next"},
		func(string) (int, bool, error) { return 0, false, nil },
		func(string) (task.TaskExtensionInfo, error) { attempts++; return nil, errors.New("fixture stopped") },
	)
	if err == nil || code != 500 || attempts != 1 || got.Accepted != 0 || got.Unconfirmed != 1 || got.NotAttempted != 1 {
		t.Fatalf("receipt %+v, attempts %d, error %v (%d)", got, attempts, err, code)
	}
}
