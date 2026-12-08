package handles

import "testing"

func TestShortsPlayPolicyDoesNotWarmOrChooseOriginalInSaver(t *testing.T) {
	defaults := shortsPlayPolicy{}
	if !defaults.prewarm("ticket") || defaults.prewarm("") || !defaults.directOrigin("origin") || !defaults.readTicketCache("revision") {
		t.Fatal("default playback changed")
	}
	saver := shortsPlayPolicy{saver: true}
	if saver.prewarm("ticket") || saver.directOrigin("origin") || !saver.readTicketCache("revision") {
		t.Fatal("saver must avoid prewarm and direct source without discarding valid cache")
	}
	fresh := shortsPlayPolicy{fresh: true, saver: true}
	if fresh.readTicketCache("revision") || fresh.prewarm("ticket") || defaults.readTicketCache("") {
		t.Fatal("explicit refresh or unknown revision must bypass cache")
	}
}
