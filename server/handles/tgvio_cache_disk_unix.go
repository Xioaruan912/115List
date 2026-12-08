//go:build linux || darwin || freebsd || dragonfly || aix

package handles

import "syscall"

type diskUsageInfo struct {
	TotalBytes uint64 `json:"total_bytes"`
	UsedBytes  uint64 `json:"used_bytes"`
	FreeBytes  uint64 `json:"free_bytes"`
}

// Filesystems with reserved blocks may report a negative Bavail on FreeBSD.
// Clamp before the unsigned conversion; Linux exposes the same field as uint64.
func availableBlockBytes[T int64 | uint64](blocks T, size uint64) uint64 {
	if blocks <= 0 {
		return 0
	}
	return uint64(blocks) * size
}

func readHostDiskUsage(path string) *diskUsageInfo {
	var st syscall.Statfs_t
	if err := syscall.Statfs(path, &st); err != nil {
		return nil
	}
	bsize := uint64(st.Bsize)
	total := availableBlockBytes(st.Blocks, bsize)
	free := availableBlockBytes(st.Bavail, bsize)
	rawFree := availableBlockBytes(st.Bfree, bsize)
	var used uint64
	if total >= rawFree {
		used = total - rawFree
	}
	return &diskUsageInfo{
		TotalBytes: total,
		UsedBytes:  used,
		FreeBytes:  free,
	}
}
