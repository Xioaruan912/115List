package collection

import (
	"context"
	"testing"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/core"
)

func TestCollectionDetectionAndResolution(t *testing.T) {
	ctx := core.ClassifyContext{Dir: "/115/影视库", IsLibraryRoot: true}
	if ok, role, _ := Detect(ctx, "周星驰电影合集"); !ok || role != core.RoleCollectionDir {
		t.Fatalf("expected RoleCollectionDir for 周星驰电影合集, got ok=%v role=%s", ok, role)
	}
	if ok, role, id := Detect(ctx, "漫威动画"); !ok || role != core.RoleCategoryDir || id != 747874 {
		t.Fatalf("expected RoleCategoryDir + 747874 for 漫威动画, got ok=%v role=%s id=%d", ok, role, id)
	}
	res := Resolve(context.Background(), nil, core.ClassifyContext{Dir: "/115/影视库/蜘蛛侠合集"}, "蜘蛛侠系列 (三部曲 + 超凡 + 漫威 +动画)", []string{"/a.jpg", "/b.jpg"})
	if res == nil || !res.UseChildMosaic || len(res.MemberPosters) != 2 {
		t.Fatalf("unexpected resolved collection: %+v", res)
	}
}
