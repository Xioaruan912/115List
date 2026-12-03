//go:build unix

package handles

import "syscall"

type diskUsageInfo struct {
	TotalBytes uint64 `json:"total_bytes"`
	UsedBytes  uint64 `json:"used_bytes"`
	FreeBytes  uint64 `json:"free_bytes"`
}

func readHostDiskUsage(path string) *diskUsageInfo {
	var st syscall.Statfs_t
	if err := syscall.Statfs(path, &st); err != nil {
		return nil
	}
	bsize := uint64(st.Bsize)
	total := st.Blocks * bsize
	free := st.Bavail * bsize
	var used uint64
	if total >= st.Bfree*bsize {
		used = total - st.Bfree*bsize
	}
	return &diskUsageInfo{
		TotalBytes: total,
		UsedBytes:  used,
		FreeBytes:  free,
	}
}
