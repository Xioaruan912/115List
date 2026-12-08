//go:build !(linux || darwin || freebsd || dragonfly || aix)

package handles

type diskUsageInfo struct {
	TotalBytes uint64 `json:"total_bytes"`
	UsedBytes  uint64 `json:"used_bytes"`
	FreeBytes  uint64 `json:"free_bytes"`
}

func readHostDiskUsage(_ string) *diskUsageInfo {
	return nil
}
