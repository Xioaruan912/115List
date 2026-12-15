package classifier

import (
	"strconv"
	"strings"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/core"
)

// Classify assigns content hierarchy Role, MediaTypeHint, and Confidence using zero-drive-request
// evidence (entry metadata, ancestor path context, and sibling distribution).
func Classify(ctx core.ClassifyContext, entry core.EntryInput) Classification {
	name := strings.TrimSpace(entry.Name)
	if name == "" {
		return Classification{Role: core.RoleUnknown, MediaTypeHint: core.TypeUnknown, Confidence: 0, Reason: "empty-name"}
	}

	// 1. Inside an auxiliary/internal ancestor (e.g. .../Subs/Dexter.New.Blood.S01E03...)
	if HasAuxAncestor(ctx.Dir) {
		role := core.RoleAuxFile
		if entry.IsDir || !entry.IsDirKnown && !MediaExtRe.MatchString(name) {
			role = core.RoleAuxDir
		}
		return Classification{Role: role, MediaTypeHint: core.TypeUnknown, Confidence: 100, Reason: "aux-ancestor"}
	}

	// 2. Sidecar / subtitle / artwork files are always auxiliary files.
	if (!entry.IsDirKnown || !entry.IsDir) && (SubtitleExtRe.MatchString(name) || SidecarExtRe.MatchString(name)) {
		return Classification{Role: core.RoleAuxFile, MediaTypeHint: core.TypeUnknown, Confidence: 100, Reason: "aux-extension"}
	}

	// 3. Auxiliary directory or internal dot/adult entry.
	isDir := entry.IsDir || (!entry.IsDirKnown && !MediaExtRe.MatchString(name))
	if isDir && IsAuxDirName(name, ctx.IsLibraryRoot, ctx.Siblings) {
		return Classification{Role: core.RoleAuxDir, MediaTypeHint: core.TypeUnknown, Confidence: 95, Reason: "aux-dir"}
	}
	if !isDir && (IsInternalName(name) || AdultCodeRe.MatchString(name) || BDMenuTagRe.MatchString(name)) {
		return Classification{Role: core.RoleAuxFile, MediaTypeHint: core.TypeUnknown, Confidence: 95, Reason: "aux-file"}
	}

	var tmdbID int
	var imdbID string
	if m := TMDBTagRe.FindStringSubmatch(name); m != nil {
		tmdbID, _ = strconv.Atoi(m[1])
	}
	if m := IMDbTagRe.FindStringSubmatch(name); m != nil {
		imdbID = "tt" + m[1]
	}

	season := ExtractSeason(name)
	noExt := MediaExtRe.ReplaceAllString(name, "")

	// 4. Known category shelf or explicit collection directory.
	lowerFold := strings.ToLower(strings.TrimSpace(noExt))
	if isDir && KnownCategoryShelves[lowerFold] {
		return Classification{
			Role:          core.RoleCategoryDir,
			MediaTypeHint: core.TypeCollection,
			Confidence:    95,
			Reason:        "known-category-shelf",
		}
	}
	if isDir && (CollectionWordRe.MatchString(noExt) || MultiPartPlusRe.MatchString(noExt)) && !SingleEpisodeRe.MatchString(noExt) && season == 0 {
		return Classification{
			Role:          core.RoleCollectionDir,
			MediaTypeHint: core.TypeCollection,
			Confidence:    92,
			Reason:        "collection-marker",
		}
	}

	// 5. Explicit single-episode tag (e.g. S01E03, EP03, 第03集), whether file or wrapper folder.
	// Note: at a library root, a standalone folder with an episode tag may still be absorbed by autoOrganize,
	// so it carries RoleEpisode (which blocks standalone work poster lookup & unmatched reporting).
	if SingleEpisodeRe.MatchString(noExt) {
		return Classification{
			Role:           core.RoleEpisode,
			MediaTypeHint:  core.TypeSeries,
			Season:         season,
			ExplicitTMDBID: tmdbID,
			ExplicitIMDbID: imdbID,
			Confidence:     92,
			Reason:         "single-episode-tag",
		}
	}

	// 6. Variety show issue / date episode.
	if VarietyDateRe.MatchString(noExt) || VarietyIssueRe.MatchString(noExt) {
		role := core.RoleIssue
		if isDir && !VarietyDateRe.MatchString(noExt) && !VarietyIssueRe.MatchString(noExt) {
			role = core.RoleWork
		}
		if VarietyIssueRe.MatchString(noExt) || (!isDir && VarietyDateRe.MatchString(noExt)) {
			return Classification{
				Role:           role,
				MediaTypeHint:  core.TypeVariety,
				Season:         season,
				ExplicitTMDBID: tmdbID,
				ExplicitIMDbID: imdbID,
				Confidence:     88,
				Reason:         "variety-issue-marker",
			}
		}
	}

	// 7. Season directory inside a series/anime/variety parent (or explicit season folder).
	if isDir && season > 0 {
		// Season pack or season folder. If it has a parent series context or pure season naming, mark RoleSeason.
		if ctx.ParentRole == core.RoleWork && (ctx.ParentMediaType == core.TypeSeries || ctx.ParentMediaType == core.TypeAnime || ctx.ParentMediaType == core.TypeVariety || ctx.ParentMediaType == core.TypeDocumentary) {
			return Classification{
				Role:           core.RoleSeason,
				MediaTypeHint:  ctx.ParentMediaType,
				Season:         season,
				ExplicitTMDBID: tmdbID,
				ExplicitIMDbID: imdbID,
				Confidence:     90,
				Reason:         "season-under-series",
			}
		}
		// Standalone season pack folder at root/series level (e.g. Dexter.New.Blood.S01.1080p...)
		return Classification{
			Role:           core.RoleSeason,
			MediaTypeHint:  core.TypeSeries,
			Season:         season,
			ExplicitTMDBID: tmdbID,
			ExplicitIMDbID: imdbID,
			Confidence:     85,
			Reason:         "season-marker",
		}
	}

	// 8. Anime fansub heuristic when not matched as single episode above.
	mediaHint := core.TypeUnknown
	if FansubTagRe.MatchString(name) {
		mediaHint = core.TypeAnime
	}

	conf := 78
	if tmdbID > 0 || imdbID != "" {
		conf = 98
	} else if ParenYearRe.MatchString(noExt) {
		conf = 88
	}

	return Classification{
		Role:           core.RoleWork,
		MediaTypeHint:  mediaHint,
		Season:         season,
		ExplicitTMDBID: tmdbID,
		ExplicitIMDbID: imdbID,
		Confidence:     conf,
		Reason:         "work-default",
	}
}
