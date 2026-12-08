//go:build linux || darwin || freebsd || dragonfly || aix

package handles

import "testing"

func TestCacheDiskAvailableBlocks(t *testing.T) {
	if got := availableBlockBytes(int64(-1), 4096); got != 0 {
		t.Fatalf("negative signed available blocks wrapped to %d bytes", got)
	}
	if got := availableBlockBytes(uint64(5), 4096); got != 20480 {
		t.Fatalf("available positive blocks: got %d bytes", got)
	}
	if info := readHostDiskUsage(t.TempDir()); info == nil || info.TotalBytes == 0 || info.UsedBytes > info.TotalBytes || info.FreeBytes > info.TotalBytes {
		t.Fatalf("unexpected disk usage: %+v", info)
	}
}
