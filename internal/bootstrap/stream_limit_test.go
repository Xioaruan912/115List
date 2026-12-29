package bootstrap

import (
	"context"
	"golang.org/x/time/rate"
	"testing"
	"time"
)

func TestManageLimits(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	l := blockBurstLimiter{rate.NewLimiter(streamFilterNegative(0))}
	if l.WaitN(ctx, 32) == nil || ctx.Err() != nil {
		t.Fatal("zero limit stalled or bypassed")
	}
	for _, n := range []int{-1, 1, -2} {
		r, b := streamFilterNegative(n)
		l.SetLimit(r)
		l.SetBurst(b)
		if err := l.WaitN(ctx, 1); err != nil {
			t.Fatal(err)
		}
	}
	cancel()
	if l.WaitN(ctx, 1) == nil {
		t.Fatal("ignored cancellation")
	}
}
