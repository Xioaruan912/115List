package op

import (
	"path"
	"strings"

	"github.com/OpenListTeam/OpenList/v4/internal/errs"
	"github.com/OpenListTeam/OpenList/v4/pkg/utils"
)

type copyLocation struct {
	namespace string
	path      string
}

// CheckCopyDestination rejects detectable recursive copies before any write.
// It compares segment boundaries, resolves configured Alias paths, and can
// recognize a local directory exposed by multiple mount names.
func CheckCopyDestination(src, dstDir string) error {
	src, dstDir = utils.FixAndCleanPath(src), utils.FixAndCleanPath(dstDir)
	if utils.IsSubPath(src, dstDir) || path.Dir(src) == dstDir {
		return errs.CopyIntoSelf
	}
	sources, err := copyLocations(src, 0, new(int))
	if err != nil {
		return err
	}
	destinations, err := copyLocations(dstDir, 0, new(int))
	if err != nil {
		return err
	}
	for _, source := range sources {
		for _, destination := range destinations {
			if source.namespace == destination.namespace &&
				(utils.IsSubPath(source.path, destination.path) || path.Dir(source.path) == destination.path) {
				return errs.CopyIntoSelf
			}
		}
	}
	return nil
}

func copyLocations(raw string, depth int, budget *int) ([]copyLocation, error) {
	*budget = *budget + 1
	if depth >= 12 || *budget > 64 {
		return nil, errs.TransferTargetUnverified
	}
	raw = utils.FixAndCleanPath(raw)
	storages := getStoragesByPath(raw)
	if len(storages) == 0 {
		// Actual write-path existence and authorization are checked as
		// usual. There is no additional location identity to compare.
		return nil, nil
	}
	var ret []copyLocation
	for _, storage := range storages {
		mount := storage.GetStorage().MountPath
		actual := utils.FixAndCleanPath(strings.TrimPrefix(raw, utils.GetActualMountPath(mount)))
		if mapper, ok := storage.(interface{ CopyBackingPaths(string) []string }); ok {
			strict := mapper.CopyBackingPaths(actual)
			if len(strict) == 0 {
				return nil, errs.TransferTargetUnverified
			}
			for _, backing := range strict {
				locations, err := copyLocations(backing, depth+1, budget)
				if err != nil || len(locations) == 0 {
					return nil, errs.TransferTargetUnverified
				}
				ret = append(ret, locations...)
			}
			continue
		}
		if local, ok := storage.(interface{ CopyLocalPath(string) string }); ok {
			ret = append(ret, copyLocation{"local", local.CopyLocalPath(actual)})
		} else {
			ret = append(ret, copyLocation{"mount:" + mount, actual})
		}
	}
	return ret, nil
}
