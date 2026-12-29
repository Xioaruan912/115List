package search

import (
	"context"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/errs"
	"github.com/OpenListTeam/OpenList/v4/internal/fs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/search/searcher"
	"github.com/OpenListTeam/OpenList/v4/internal/setting"

	mapset "github.com/deckarep/golang-set/v2"
	log "github.com/sirupsen/logrus"
)

// Reserve the job before clearing anything. The owner releases it only
// after the last batch and progress write, including on stop or failure.
var indexStart sync.Mutex
var Quit atomic.Pointer[chan struct{}]

func Running() bool { return Quit.Load() != nil }

type IndexRun struct{ stop chan struct{} }

func BeginIndex() (*IndexRun, error) {
	indexStart.Lock()
	defer indexStart.Unlock()
	if instance == nil {
		return nil, errs.SearchNotAvailable
	}
	run := &IndexRun{stop: make(chan struct{}, 1)}
	if !Quit.CompareAndSwap(nil, &run.stop) {
		return nil, errs.BuildIndexIsRunning
	}
	return run, nil
}
func (r *IndexRun) Close() { Quit.CompareAndSwap(&r.stop, nil) }
func (r *IndexRun) check(ctx context.Context) error {
	select {
	case <-r.stop:
		return context.Canceled
	default:
		return ctx.Err()
	}
}

// WalkFS is synchronous. Flush bounded batches on the walker's goroutine
// so a failed write cannot race a successful final progress report.
func (r *IndexRun) Build(ctx context.Context, indexPaths, ignorePaths []string, maxDepth int, full bool) (err error) {
	progress, _ := Progress()
	if progress == nil {
		progress = &model.IndexProgress{}
	}
	progress.IsDone = false
	progress.Error = ""
	defer func() {
		now := time.Now()
		progress.IsDone = true
		if err != nil {
			progress.Error = err.Error()
		} else {
			progress.LastDoneTime = &now
		}
		WriteProgress(progress)
	}()
	admin, err := op.GetAdmin()
	if err != nil {
		return err
	}
	if err = r.check(ctx); err != nil {
		return err
	}
	if full {
		if err = Clear(ctx); err != nil {
			return err
		}
		progress.ObjCount = 0
	} else {
		for _, p := range indexPaths {
			if err = r.check(ctx); err != nil {
				return err
			}
			if err = Del(ctx, p); err != nil {
				return err
			}
		}
	}
	WriteProgress(progress)
	batch := make([]ObjWithParent, 0, 1000)
	last := time.Now()
	flush := func() error {
		if err := r.check(ctx); err != nil {
			return err
		}
		if len(batch) == 0 {
			return nil
		}
		if err := BatchIndex(ctx, batch); err != nil {
			return err
		}
		if full {
			progress.ObjCount += uint64(len(batch))
		}
		clear(batch)
		batch = batch[:0]
		if time.Since(last) >= 5*time.Second {
			WriteProgress(progress)
			last = time.Now()
		}
		return nil
	}
	walk := func(p string, info model.Obj) error {
		if err := r.check(ctx); err != nil {
			return err
		}
		for _, prefix := range ignorePaths {
			if strings.HasPrefix(p, prefix) {
				if info.IsDir() {
					return filepath.SkipDir
				}
				return nil
			}
		}
		if storage, _, err := op.GetStorageAndActualPath(p); err == nil && storage.GetStorage().DisableIndex {
			if info.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		if p == "/" {
			return nil
		}
		batch = append(batch, ObjWithParent{Obj: info, Parent: path.Dir(p)})
		if len(batch) == cap(batch) || time.Since(last) >= 5*time.Second {
			return flush()
		}
		return nil
	}
	for _, p := range indexPaths {
		if err = r.check(ctx); err != nil {
			return err
		}
		fi, err := fs.Get(ctx, p, &fs.GetArgs{})
		if err != nil {
			return err
		}
		if err = fs.WalkFS(context.WithValue(ctx, conf.UserKey, admin), maxDepth, p, fi, walk); err != nil {
			return err
		}
	}
	if err = flush(); err != nil {
		return err
	}
	// Incremental runs replace subtrees, so adding batch sizes double-counts
	// existing entries. Count in the local index, never walk the drive twice.
	if counter, ok := instance.(interface {
		IndexCount(context.Context) (uint64, error)
	}); ok {
		count, countErr := counter.IndexCount(ctx)
		if countErr != nil {
			return countErr
		}
		progress.ObjCount = count
	}
	return nil
}

func Del(ctx context.Context, prefix string) error {
	return instance.Del(ctx, prefix)
}

func Clear(ctx context.Context) error {
	return instance.Clear(ctx)
}

func Config(ctx context.Context) searcher.Config {
	return instance.Config()
}

func Update(ctx context.Context, parent string, objs []model.Obj) {
	if instance == nil || !instance.Config().AutoUpdate || !setting.GetBool(conf.AutoUpdateIndex) || Running() {
		return
	}
	if isIgnorePath(parent) {
		return
	}
	// only update when index have built
	progress, err := Progress()
	if err != nil {
		log.Errorf("update search index error while get progress: %+v", err)
		return
	}
	if !progress.IsDone {
		return
	}

	// Use task queue for Meilisearch to avoid race conditions with async indexing
	if msInstance, ok := instance.(interface {
		EnqueueUpdate(parent string, objs []model.Obj)
	}); ok {
		// Enqueue task for async processing (diff calculation happens at consumption time)
		msInstance.EnqueueUpdate(parent, objs)
		return
	}

	unlock := lockUpdate(parent)
	defer unlock()

	nodes, err := instance.Get(ctx, parent)
	if err != nil {
		log.Errorf("update search index error while get nodes: %+v", err)
		return
	}
	now := mapset.NewSet[string]()
	for i := range objs {
		now.Add(objs[i].GetName())
	}
	old := mapset.NewSet[string]()
	for i := range nodes {
		old.Add(nodes[i].Name)
	}
	// delete data that no longer exists
	toDelete := old.Difference(now)
	toAdd := now.Difference(old)
	for i := range nodes {
		if toDelete.Contains(nodes[i].Name) && !op.HasStorage(path.Join(parent, nodes[i].Name)) {
			log.Debugf("delete index: %s", path.Join(parent, nodes[i].Name))
			err = instance.Del(ctx, path.Join(parent, nodes[i].Name))
			if err != nil {
				log.Errorf("update search index error while del old node: %+v", err)
				return
			}
		}
	}
	// collect files and folders to add in batch
	var toAddObjs []ObjWithParent
	for i := range objs {
		if toAdd.Contains(objs[i].GetName()) {
			log.Debugf("add index: %s", path.Join(parent, objs[i].GetName()))
			toAddObjs = append(toAddObjs, ObjWithParent{
				Parent: parent,
				Obj:    objs[i],
			})
		}
	}
	// batch index all files and folders at once
	if len(toAddObjs) > 0 {
		err = BatchIndex(ctx, toAddObjs)
		if err != nil {
			log.Errorf("update search index error while batch index new nodes: %+v", err)
			return
		}
	}
}

func init() {
	op.RegisterObjsUpdateHook(Update)
}
