package handles

import "testing"

func TestSettleOrganize(t *testing.T) {
	for _, stable := range []int{1, 3, 4, 5} {
		calls := 0
		done, _, why, err := settleOrganize("/lib/Show", func(dir string) (bool, string, autoWhy, bool, error) {
			calls++
			return true, dir, autoWhy{batch: "test"}, calls < stable, nil
		})
		if err != nil || done != (stable <= 4) || calls != min(stable, 4) || (!done && why.need != "verify") {
			t.Fatal(stable, calls, done, why, err)
		}
	}
}
