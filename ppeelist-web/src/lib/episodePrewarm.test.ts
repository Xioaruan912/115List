import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CloudVideo } from "../api/fs";
import type { MediaSegments } from "../api/segments";
import { AUTO_SKIP_INTRO_KEY, DANMAKU_PREFS_KEY } from "./playerPrefs";
import { saveProgress } from "./progress";
import { useProfiles } from "../stores/profiles";
import { useSession } from "../stores/session";

const mocks = vi.hoisted(() => ({
  cloudVideo: vi.fn(),
  cloudTracks: vi.fn(),
  fetchVideoSegments: vi.fn(),
  danmakuMatch: vi.fn(),
  prefetchHlsSegments: vi.fn(),
  clearPrefetchedHlsKeys: vi.fn(),
}));

vi.mock("../api/fs", () => ({
  cloudVideo: mocks.cloudVideo,
  cloudTracks: mocks.cloudTracks,
}));
vi.mock("../api/segments", () => ({
  fetchVideoSegments: mocks.fetchVideoSegments,
}));
vi.mock("../api/danmaku", () => ({
  danmakuApi: {
    match: mocks.danmakuMatch,
  },
}));
vi.mock("./hlsPrewarm", async importOriginal => ({
  ...(await importOriginal<typeof import("./hlsPrewarm")>()),
  prefetchHlsSegments: mocks.prefetchHlsSegments,
  clearPrefetchedHlsKeys: mocks.clearPrefetchedHlsKeys,
}));

import {
  clearEpisodePrewarmCache,
  createPrewarmBackoff,
  evictPrewarmedCloudVideo,
  loadOrPrewarmCloudVideo,
  peekPrewarmedCloudVideo,
  peekPrewarmedDanmaku,
  peekPrewarmedSegments,
  prewarmNextEpisode,
} from "./episodePrewarm";

const SAMPLE_CLOUD: CloudVideo = {
  ticket: "tk-ep2",
  qualities: [{ id: "UD", name: "1080P", width: 1920, height: 1080, bandwidth: 4_000_000 }],
};

describe("episodePrewarm coordinator", () => {
  beforeEach(() => {
    clearEpisodePrewarmCache();
    localStorage.clear();
    localStorage.setItem(DANMAKU_PREFS_KEY, JSON.stringify({ enabled: true }));
    vi.clearAllMocks();
    mocks.cloudVideo.mockResolvedValue({ ...SAMPLE_CLOUD });
    mocks.cloudTracks.mockResolvedValue({ subtitles: [{ id: "c1", title: "中文", format: "srt" }] });
    mocks.fetchVideoSegments.mockResolvedValue({ episodic: true, intro: { start: 0, end: 90, source: "aniskip" } } satisfies MediaSegments);
    mocks.danmakuMatch.mockResolvedValue({ enabled: true, comments: [{ t: 10, text: "hi" }], high_energy: [] });
    mocks.prefetchHlsSegments.mockResolvedValue(true);
    useSession.setState({ me: { id: 1, username: "alice", role: 2, permission: 0, base_path: "/", disabled: false, otp: false, sso_id: "" } as never, status: "ready" });
    useProfiles.setState({ activeId: "p1", activeLocked: false });
  });

  afterEach(() => {
    clearEpisodePrewarmCache();
  });

  const next = { path: "/115/Test/S01E05.mkv", cloudCapable: true, qualityPref: "1080P" };

  it("does not report ready for failed or unavailable media", async () => {
    mocks.cloudVideo.mockRejectedValueOnce(new Error("cannot acquire ticket"));
    expect(await prewarmNextEpisode(next)).toBe(false);
    mocks.prefetchHlsSegments.mockResolvedValueOnce(false);
    expect(await prewarmNextEpisode(next)).toBe(false);
    expect(await prewarmNextEpisode({ ...next, qualityPref: "origin" })).toBe(false);
    expect(await prewarmNextEpisode({ ...next, cloudCapable: false })).toBe(false);
  });

  it("starts media and finishes even while tracks and danmaku are pending", async () => {
    mocks.cloudTracks.mockReturnValueOnce(new Promise(() => {}));
    mocks.danmakuMatch.mockReturnValueOnce(new Promise(() => {}));
    const result = prewarmNextEpisode(next);
    await vi.waitFor(() => expect(mocks.prefetchHlsSegments).toHaveBeenCalledTimes(1), { timeout: 400 });
    expect(await result).toBe(true);
  }, 1000);

  it("keeps the opening and covers the later intro exit on a healthy stream", async () => {
    mocks.fetchVideoSegments.mockResolvedValueOnce({ episodic: true, intro: { start: 177.48, end: 262.48, source: "aniskip" } });
    expect(await prewarmNextEpisode({ ...next, provenHealthy: true })).toBe(true);
    expect(mocks.prefetchHlsSegments.mock.calls[0].slice(3)).toEqual([2, undefined, 0]);
    await vi.waitFor(() => expect(mocks.prefetchHlsSegments).toHaveBeenCalledWith(
      "tk-ep2", SAMPLE_CLOUD.qualities, "1080P", 1, undefined, 262.48,
    ));
  });

  it("hands a pending ticket to playback when unmount cleanup runs first", async () => {
    let finish!: (info: CloudVideo) => void;
    mocks.cloudVideo.mockReturnValueOnce(new Promise<CloudVideo>(resolve => { finish = resolve; }));
    const ctrl = new AbortController();
    const warm = loadOrPrewarmCloudVideo({ path: next.path, prewarm: true, signal: ctrl.signal });
    ctrl.abort();
    const playback = loadOrPrewarmCloudVideo({ path: next.path });
    finish(SAMPLE_CLOUD);
    await expect(warm).rejects.toThrow();
    await expect(playback).resolves.toMatchObject({ ticket: "tk-ep2" });
    expect(mocks.cloudVideo).toHaveBeenCalledTimes(1);
  });

  it("limits automatic retries by episode and resets on success", () => {
    const guard = createPrewarmBackoff();
    vi.useFakeTimers();
    try {
      guard.record("episode2", false);
      expect(guard.blocked("episode2")).toBe(true);
      expect(guard.blocked("episode3")).toBe(false);
      vi.advanceTimersByTime(15_000);
      expect(guard.blocked("episode2")).toBe(false);
      guard.record("episode2", false);
      vi.advanceTimersByTime(60_000);
      expect(guard.blocked("episode2")).toBe(true);
      guard.record("episode2", true);
      expect(guard.blocked("episode2")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not hold the opening hostage to slow intro detection", async () => {
    localStorage.setItem(AUTO_SKIP_INTRO_KEY, "1");
    mocks.fetchVideoSegments.mockReturnValueOnce(new Promise(() => {}));
    expect(await prewarmNextEpisode({ ...next, provenHealthy: true })).toBe(true);
    expect(mocks.prefetchHlsSegments).toHaveBeenCalledWith(
      "tk-ep2", SAMPLE_CLOUD.qualities, "1080P", 2, undefined, 0,
    );
  }, 1000);

  it("prewarms ticket, segments, danmaku, cloud subs, and cold-open target HLS segments", async () => {
    localStorage.setItem(AUTO_SKIP_INTRO_KEY, "1");
    const ok = await prewarmNextEpisode({
      path: "/115/Show/S01E02.mkv",
      cloudCapable: true,
      qualityPref: "auto",
      force: true,
    });
    expect(ok).toBe(true);
    expect(mocks.cloudVideo).toHaveBeenCalledTimes(1);
    expect(mocks.fetchVideoSegments).toHaveBeenCalledTimes(1);
    expect(mocks.danmakuMatch).toHaveBeenCalledTimes(1);
    expect(mocks.cloudTracks).toHaveBeenCalledTimes(1);
    expect(mocks.prefetchHlsSegments).toHaveBeenCalledWith(
      "tk-ep2",
      SAMPLE_CLOUD.qualities,
      "auto",
      2,
      undefined,
      90,
    );

    expect(peekPrewarmedCloudVideo("/115/Show/S01E02.mkv")?.ticket).toBe("tk-ep2");
    expect(peekPrewarmedSegments("/115/Show/S01E02.mkv")?.intro?.end).toBe(90);
    expect(peekPrewarmedDanmaku("/115/Show/S01E02.mkv")?.comments).toHaveLength(1);

    // Subsequent load hits cache without extra network call
    const cached = await loadOrPrewarmCloudVideo({ path: "/115/Show/S01E02.mkv" });
    expect(cached.ticket).toBe("tk-ep2");
    expect(mocks.cloudVideo).toHaveBeenCalledTimes(1);

    // Evicting forces a fresh lookup on reload
    evictPrewarmedCloudVideo("/115/Show/S01E02.mkv");
    expect(peekPrewarmedCloudVideo("/115/Show/S01E02.mkv")).toBeUndefined();
    await loadOrPrewarmCloudVideo({ path: "/115/Show/S01E02.mkv", forceRefresh: true });
    expect(mocks.cloudVideo).toHaveBeenCalledTimes(2);
  });

  it("prefers saved resume position over cold-open intro end for HLS segment prefetch", async () => {
    saveProgress("/115/Show/S01E03.mkv", 420, 1800);
    await prewarmNextEpisode({
      path: "/115/Show/S01E03.mkv",
      cloudCapable: true,
      qualityPref: "1080P",
      force: true,
    });
    expect(mocks.prefetchHlsSegments).toHaveBeenCalledWith(
      "tk-ep2",
      SAMPLE_CLOUD.qualities,
      "1080P",
      2,
      undefined,
      420,
    );
  });

  it("does not abort shared in-flight cloud request when prewarm caller aborts", async () => {
    let resolveCloud!: (v: CloudVideo) => void;
    let passedSignal: AbortSignal | undefined;
    mocks.cloudVideo.mockImplementation((_p: string, _pw: string, _pre: boolean, _q: string, sig?: AbortSignal) => {
      passedSignal = sig;
      return new Promise<CloudVideo>(resolve => { resolveCloud = resolve; });
    });

    const prewarmCtrl = new AbortController();
    const viewerCtrl = new AbortController();
    const p1 = loadOrPrewarmCloudVideo({ path: "/115/Show/S01E04.mkv", prewarm: true, signal: prewarmCtrl.signal });
    const p2 = loadOrPrewarmCloudVideo({ path: "/115/Show/S01E04.mkv", signal: viewerCtrl.signal });

    expect(mocks.cloudVideo).toHaveBeenCalledTimes(1);
    prewarmCtrl.abort();
    await expect(p1).rejects.toThrow();
    expect(passedSignal?.aborted).toBe(false);

    resolveCloud({ ...SAMPLE_CLOUD, ticket: "tk-shared" });
    await expect(p2).resolves.toMatchObject({ ticket: "tk-shared" });
  });

  it("isolates private/password/cloud-private items from ordinary metadata and clears on switch", async () => {
    await prewarmNextEpisode({
      path: "/@private/Secret/S01E02.mp4",
      cloudCapable: true,
      privateSpace: true,
      force: true,
    });
    expect(mocks.fetchVideoSegments).not.toHaveBeenCalled();
    expect(mocks.danmakuMatch).not.toHaveBeenCalled();
    expect(mocks.cloudTracks).not.toHaveBeenCalled();
    expect(peekPrewarmedCloudVideo("/@private/Secret/S01E02.mp4", "", true)?.ticket).toBe("tk-ep2");
    expect(peekPrewarmedCloudVideo("/@private/Secret/S01E02.mp4", "", false)).toBeUndefined();

    // Password-protected ordinary path also skips ordinary metadata
    mocks.cloudVideo.mockClear();
    await prewarmNextEpisode({
      path: "/115/Locked/S01E02.mp4",
      password: "secret",
      cloudCapable: true,
      force: true,
    });
    expect(mocks.fetchVideoSegments).not.toHaveBeenCalled();
    expect(mocks.danmakuMatch).not.toHaveBeenCalled();

    // Server flagging private: true skips ordinary metadata too
    mocks.cloudVideo.mockResolvedValueOnce({ ...SAMPLE_CLOUD, private: true });
    await prewarmNextEpisode({
      path: "/115/Hidden/S01E02.mp4",
      cloudCapable: true,
      force: true,
    });
    expect(mocks.fetchVideoSegments).not.toHaveBeenCalled();
    expect(mocks.danmakuMatch).not.toHaveBeenCalled();

    // Profile switch clears caches immediately
    useProfiles.setState({ activeId: "p2" });
    expect(peekPrewarmedCloudVideo("/@private/Secret/S01E02.mp4", "", true)).toBeUndefined();
    expect(mocks.clearPrefetchedHlsKeys).toHaveBeenCalled();

    // private-hide event clears caches immediately
    await prewarmNextEpisode({
      path: "/115/Show/S01E05.mkv",
      cloudCapable: true,
      force: true,
    });
    expect(peekPrewarmedCloudVideo("/115/Show/S01E05.mkv")?.ticket).toBe("tk-ep2");
    window.dispatchEvent(new Event("private-hide"));
    expect(peekPrewarmedCloudVideo("/115/Show/S01E05.mkv")).toBeUndefined();
  });

  it("ignores proxy false-positive slow-2g hints and only blocks on explicit saveData", async () => {
    const origConn = (navigator as Navigator & { connection?: unknown }).connection;
    try {
      // Proxy/TUN often reports slow-2g + low downlink while saveData is false
      Object.defineProperty(navigator, "connection", {
        configurable: true,
        value: { effectiveType: "slow-2g", downlink: 0.4, saveData: false },
      });
      const okProxy = await prewarmNextEpisode({
        path: "/115/ProxyShow/S01E02.mkv",
        cloudCapable: true,
        qualityPref: "1080P",
        provenHealthy: true,
      });
      expect(okProxy).toBe(true);
      expect(mocks.cloudVideo).toHaveBeenCalledTimes(1);
      expect(mocks.prefetchHlsSegments).toHaveBeenCalledWith(
        "tk-ep2",
        SAMPLE_CLOUD.qualities,
        "1080P",
        2,
        undefined,
        0,
      );

      // Without provenHealthy under low effectiveType, conservatively warms 1 segment
      mocks.cloudVideo.mockClear();
      mocks.prefetchHlsSegments.mockClear();
      const okLight = await prewarmNextEpisode({
        path: "/115/ProxyShow/S01E03.mkv",
        cloudCapable: true,
        qualityPref: "auto",
      });
      expect(okLight).toBe(true);
      expect(mocks.prefetchHlsSegments).toHaveBeenCalledWith(
        "tk-ep2",
        SAMPLE_CLOUD.qualities,
        "auto",
        1,
        undefined,
        0,
      );

      // Explicit Data Saver (saveData: true) still blocks automatic prewarm unless forced
      mocks.cloudVideo.mockClear();
      Object.defineProperty(navigator, "connection", {
        configurable: true,
        value: { effectiveType: "4g", downlink: 10, saveData: true },
      });
      const blocked = await prewarmNextEpisode({
        path: "/115/ProxyShow/S01E04.mkv",
        cloudCapable: true,
      });
      expect(blocked).toBe(false);
      expect(mocks.cloudVideo).not.toHaveBeenCalled();

      const forced = await prewarmNextEpisode({
        path: "/115/ProxyShow/S01E04.mkv",
        cloudCapable: true,
        force: true,
      });
      expect(forced).toBe(true);
      expect(mocks.cloudVideo).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(navigator, "connection", {
        configurable: true,
        value: origConn,
      });
    }
  });
});
