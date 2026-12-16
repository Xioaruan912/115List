package classifier

import (
	"testing"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/core"
)

func TestClassifyHierarchy(t *testing.T) {
	cases := []struct {
		name     string
		ctx      core.ClassifyContext
		entry    core.EntryInput
		wantRole core.NodeRole
		wantType core.MediaType
	}{
		{
			name:     "subs dir inside release folder",
			ctx:      core.ClassifyContext{Dir: "/115/影视库/嗜血法医 (2006)/Dexter.New.Blood.S01.1080p"},
			entry:    core.EntryInput{Name: "Subs", IsDir: true, IsDirKnown: true},
			wantRole: core.RoleAuxDir,
		},
		{
			name:     "rarbg episode dir inside subs ancestor",
			ctx:      core.ClassifyContext{Dir: "/115/影视库/嗜血法医 (2006)/Dexter.New.Blood.S01.1080p/Subs"},
			entry:    core.EntryInput{Name: "Dexter.New.Blood.S01E03.1080p.BluRay.x265-RARBG[eztv.re]", IsDir: true, IsDirKnown: true},
			wantRole: core.RoleAuxDir,
		},
		{
			name:     "extensionless single episode folder outside subs",
			ctx:      core.ClassifyContext{Dir: "/115/影视库/嗜血法医：杀魔新生 (2021)"},
			entry:    core.EntryInput{Name: "Dexter.New.Blood.S01E04.1080p.BluRay.x265-RARBG", IsDir: true, IsDirKnown: true},
			wantRole: core.RoleEpisode,
			wantType: core.TypeSeries,
		},
		{
			name:     "root work named Extras (2005) protected",
			ctx:      core.ClassifyContext{Dir: "/115/影视库", IsLibraryRoot: true},
			entry:    core.EntryInput{Name: "Extras (2005)", IsDir: true, IsDirKnown: true},
			wantRole: core.RoleWork,
		},
		{
			name:     "collection folder",
			ctx:      core.ClassifyContext{Dir: "/115/影视库", IsLibraryRoot: true},
			entry:    core.EntryInput{Name: "周星驰电影合集", IsDir: true, IsDirKnown: true},
			wantRole: core.RoleCollectionDir,
			wantType: core.TypeCollection,
		},
		{
			name:     "known category shelf",
			ctx:      core.ClassifyContext{Dir: "/115/影视库", IsLibraryRoot: true},
			entry:    core.EntryInput{Name: "漫威动画", IsDir: true, IsDirKnown: true},
			wantRole: core.RoleCategoryDir,
			wantType: core.TypeCollection,
		},
		{
			name:     "spider-man multi-part series box",
			ctx:      core.ClassifyContext{Dir: "/115/影视库/蜘蛛侠合集"},
			entry:    core.EntryInput{Name: "蜘蛛侠系列 (三部曲 + 超凡 + 漫威 +动画)", IsDir: true, IsDirKnown: true},
			wantRole: core.RoleCollectionDir,
			wantType: core.TypeCollection,
		},
		{
			name:     "season pack folder",
			ctx:      core.ClassifyContext{Dir: "/115/影视库/嗜血法医 (2006)"},
			entry:    core.EntryInput{Name: "嗜血法医：杀魔新生 第一季 (2021)", IsDir: true, IsDirKnown: true},
			wantRole: core.RoleSeason,
			wantType: core.TypeSeries,
		},
		{
			name:     "variety issue",
			ctx:      core.ClassifyContext{Dir: "/115/影视库/综艺/Running Man"},
			entry:    core.EntryInput{Name: "Running.Man.20240512.1080p.mp4", IsDir: false, IsDirKnown: true},
			wantRole: core.RoleIssue,
			wantType: core.TypeVariety,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := Classify(tc.ctx, tc.entry)
			if got.Role != tc.wantRole {
				t.Fatalf("role = %q, want %q (reason=%s)", got.Role, tc.wantRole, got.Reason)
			}
			if tc.wantType != "" && got.MediaTypeHint != tc.wantType {
				t.Fatalf("type = %q, want %q", got.MediaTypeHint, tc.wantType)
			}
		})
	}
}

func TestCompleteSeriesIsNotCollection(t *testing.T) {
	c := Classify(core.ClassifyContext{}, core.EntryInput{Name: "某剧 全集", IsDir: true, IsDirKnown: true})
	if c.Role != core.RoleWork {
		t.Fatalf("one completed show: %v", c)
	}
}
