package handles

import (
	"context"
	"errors"
	"testing"
)

func TestShortsBatchDeleteReportsConfirmedFailedAndUnprocessed(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var called []string
	keys := []string{"/gone", "/fail", "/gone", "/later"}
	r := deleteShortBatch(ctx, keys, func(ctx context.Context, key string) error {
		called = append(called, key)
		if key == "/fail" {
			cancel()
			return errors.New("busy")
		}
		return nil
	}, 0)
	if len(called) != 2 || r.Done != 1 || r.Failed != 1 || r.Unprocessed != 1 || len(r.DeletedKeys) != 1 || r.DeletedKeys[0] != "/gone" {
		t.Fatalf("wrong result: %+v (called %v)", r, called)
	}
}
