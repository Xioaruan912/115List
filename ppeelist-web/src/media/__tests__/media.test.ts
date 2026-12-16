import { describe, expect, it } from "vitest";
import { capabilitiesFor } from "../core/capabilities";
import { mediaInstanceKey, mediaProgressKey } from "../core/identity";
import { resolveMediaKind } from "../core/types";
import { resolveArtwork } from "../hooks/useMediaArtwork";
import { buildDanmakuParams, remoteDanmaku } from "../services/danmakuQuery";
import { buildSubtitleQuery } from "../services/subtitleQuery";

describe("media domain isolation", () => {
  it("maps categories to isolated media kinds and capabilities", () => {
    expect(resolveMediaKind({ kind: "movie" })).toBe("movie");
    expect(resolveMediaKind({ kind: "tv" })).toBe("series");
    expect(resolveMediaKind({ kind: "tv", cat: "variety" })).toBe("variety");
    expect(resolveMediaKind({ kind: "tv", cat: "anime" })).toBe("anime");
    expect(resolveMediaKind({ kind: "movie", cat: "documentary" })).toBe("documentary");
    expect(resolveMediaKind({ kind: "collection" })).toBe("collection");

    expect(capabilitiesFor("movie").hasSeasons).toBe(false);
    expect(capabilitiesFor("movie").hasVersions).toBe(true);
    expect(capabilitiesFor("variety").hasIssueDates).toBe(true);
    expect(capabilitiesFor("anime").hasAbsoluteEpisodes).toBe(true);
  });

  it.each(["anime", "documentary"] as const)("keeps both playback formats for %s", kind => {
    expect(capabilitiesFor(kind, "movie")).toMatchObject({ hasVersions: true, hasSeasons: false });
    expect(capabilitiesFor(kind, "tv")).toMatchObject({ hasVersions: false, hasSeasons: true });
  });

  it("keeps protected paths off the remote danmaku service", () => {
    expect(remoteDanmaku("/test/01.mkv", "test", true)).toBeNull();
    expect(remoteDanmaku("", "", false)).toBeNull();
  });

  it("enforces P1 artwork priority matrix", () => {
    expect(
      resolveArtwork({
        mediaKind: "movie",
        role: "work",
        manualPoster: "/ppeelist/poster/w342/m.jpg",
        moviePoster: "/ppeelist/poster/w342/a.jpg",
      }).kind,
    ).toBe("poster");

    expect(
      resolveArtwork({
        mediaKind: "series",
        role: "episode",
        videoThumb: "/thumb/1.jpg",
        seriesBackdrop: "/ppeelist/poster/w1280/bg.jpg",
      }),
    ).toEqual({ kind: "thumb", src: "/thumb/1.jpg" });

    expect(
      resolveArtwork({
        mediaKind: "series",
        role: "aux_dir",
        moviePoster: "/ppeelist/poster/w342/subs.jpg",
      }),
    ).toEqual({ kind: "folder_icon" });

    expect(
      resolveArtwork({
        mediaKind: "collection",
        role: "collection_dir",
        childPosters: ["/ppeelist/poster/w342/1.jpg", "/ppeelist/poster/w342/2.jpg"],
      }).kind,
    ).toBe("mosaic");
  });

  it("isolates path identity, progress keys, subtitle and danmaku queries", () => {
    expect(mediaInstanceKey("ordinary", "/115/剧A/Season 1")).not.toBe(
      mediaInstanceKey("ordinary", "/115/剧B/Season 1"),
    );
    expect(
      mediaProgressKey({ space: "share", kind: "series", path: "/S01E01.mkv" }, "sid123"),
    ).toBe("share:sid123/S01E01.mkv");

    expect(buildSubtitleQuery({ mediaKind: "movie", title: "沙丘2", year: 2024, season: 1 })).toEqual({
      query: "沙丘2",
      year: 2024,
      mediaKind: "movie",
    });
    expect(buildDanmakuParams({ mediaKind: "series", title: "嗜血法医", tmdbId: 1405, season: 2, episode: 1 })).toEqual({
      mediaKind: "series",
      title: "嗜血法医",
      tmdbId: 1405,
      season: 2,
      episode: 1,
    });
  });
});
