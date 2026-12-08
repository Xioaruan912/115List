//go:build linux

package local

import "golang.org/x/sys/unix"

// SupportsAtomicRecoveryRename is only exposed where a no-replace primitive
// exists. If the mounted file system doesn't implement it, the write fails
// without a fallback to os.Rename.
func (d *Local) SupportsAtomicRecoveryRename() {}

func renameNoReplace(src, dst string) error {
	return unix.Renameat2(unix.AT_FDCWD, src, unix.AT_FDCWD, dst, unix.RENAME_NOREPLACE)
}
