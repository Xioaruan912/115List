// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("./api", () => ({ ...api, apiUrl: (path: string) => path, authHeaders: () => ({}) }));

type ProgressModule = typeof import("./progress");
type Reply = { items: Record<string, { time: number; duration: number; at: number }> };
const privateEntry = { time: 120, duration: 3600, at: 9999999999999 };
const empty = { items: {} };
let progress: ProgressModule;

function deferred() {
  let resolve!: (reply: Reply) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<Reply>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

async function settle() {
  // Drain the flush -> pull chain and its request continuations.
  for (let i = 0; i < 8; i++) await Promise.resolve();
}

async function signIn(account = "A") {
  progress.syncProgress(account);
  await settle();
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  localStorage.clear();
  api.get.mockReset().mockResolvedValue(empty);
  api.post.mockReset().mockResolvedValue(empty);
  progress = await import("./progress");
});

afterEach(() => {
  progress.syncProgress(null);
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe("account-owned progress", () => {
  it("drops A's local copy, queued upload and timer on logout before B signs in", async () => {
    await signIn();
    progress.saveProgress("/private-A.mkv", 120, 3600);
    progress.syncProgress(null);
    expect(progress.recentProgress()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    await signIn("B");
    await vi.advanceTimersByTimeAsync(5000);
    window.dispatchEvent(new Event("pagehide"));
    expect(api.post.mock.calls).toEqual([]);
    expect(progress.getProgress("/private-A.mkv")).toBeUndefined();
  });

  it("drops A's queued upload when switching directly to B", async () => {
    await signIn();
    progress.saveProgress("/private-A.mkv", 120, 3600);
    await signIn("B");
    expect(api.post.mock.calls).toEqual([]);
    expect(progress.recentProgress()).toEqual([]);
  });

  it.each([null, "B"])("ignores a stale A pull after switching to %s", async next => {
    const old = deferred();
    api.get.mockReturnValueOnce(old.promise);
    await signIn();
    progress.syncProgress(next);
    await settle();
    old.resolve({ items: { "/private-A.mkv": privateEntry } });
    await settle();
    expect(progress.getProgress("/private-A.mkv")).toBeUndefined();
    expect(JSON.parse(localStorage.getItem("ppeelist:progress") ?? "{}")).toEqual({});
  });

  it.each(["success", "failure"])("ignores a stale A upload %s after B signs in", async outcome => {
    await signIn();
    const old = deferred();
    api.post.mockReturnValueOnce(old.promise);
    progress.saveProgress("/private-A.mkv", 120, 3600);
    // A repeated sync flushes immediately, then normally starts a pull.
    await signIn();
    await signIn("B");
    const pulls = api.get.mock.calls.length;
    if (outcome === "success") old.resolve({ items: { "/private-A.mkv": privateEntry } });
    else old.reject(new Error("offline"));
    await settle();
    expect(progress.getProgress("/private-A.mkv")).toBeUndefined();
    expect(api.get.mock.calls.length).toBe(pulls);
    progress.saveProgress("/B.mkv", 300, 3600);
    await vi.advanceTimersByTimeAsync(5000);
    expect(api.post.mock.calls.at(-1)?.[1]).toEqual({ items: {
      "/B.mkv": { time: 300, duration: 3600, at: expect.any(Number) },
    } });
  });

  it("rejects replies from an earlier session even when A signs back in", async () => {
    const old = deferred();
    api.get.mockReturnValueOnce(old.promise);
    await signIn();
    progress.syncProgress(null);
    await signIn();
    old.resolve({ items: { "/old-session.mkv": privateEntry } });
    await settle();
    expect(progress.getProgress("/old-session.mkv")).toBeUndefined();
  });

  it("does not migrate progress recorded while signed out after A logs out", async () => {
    await signIn();
    progress.syncProgress(null);
    progress.saveProgress("/guest.mkv", 120, 3600);
    await signIn();
    expect(progress.recentProgress()).toEqual([]);
    expect(api.post.mock.calls).toEqual([]);
  });

  it("keeps pending progress when syncing the same account again", async () => {
    await signIn();
    progress.saveProgress("/A.mkv", 120, 3600);
    await signIn();
    expect(progress.getProgress("/A.mkv")?.time).toBe(120);
    expect(api.post.mock.calls.at(-1)?.[1]).toEqual({ items: {
      "/A.mkv": { time: 120, duration: 3600, at: expect.any(Number) },
    } });
  });

  it("merges current-account server updates from pulls and upload replies", async () => {
    api.get.mockResolvedValueOnce({ items: { "/phone.mkv": privateEntry } });
    await signIn();
    expect(progress.getProgress("/phone.mkv")).toEqual(privateEntry);
    api.post.mockResolvedValueOnce({ items: { "/laptop.mkv": privateEntry } });
    progress.saveProgress("/current.mkv", 300, 3600);
    await vi.advanceTimersByTimeAsync(5000);
    expect(progress.getProgress("/laptop.mkv")).toEqual(privateEntry);
    expect(progress.getProgress("/current.mkv")?.time).toBe(300);
  });

  it("keeps undo usable within the same account", async () => {
    await signIn();
    progress.saveProgress("/A.mkv", 120, 3600);
    const undo = progress.clearProgress(["/A.mkv"]);
    expect(progress.recentProgress()).toEqual([]);
    undo();
    await vi.advanceTimersByTimeAsync(5000);
    expect(progress.getProgress("/A.mkv")?.time).toBe(120);
    expect(api.post.mock.calls.at(-1)?.[1]).toEqual({ items: {
      "/A.mkv": { time: 120, duration: 3600, at: expect.any(Number) },
    } });
  });

  it("retries same-account offline progress with the next change", async () => {
    await signIn();
    api.post.mockRejectedValueOnce(new Error("offline"));
    progress.saveProgress("/first.mkv", 120, 3600);
    await vi.advanceTimersByTimeAsync(5000);
    progress.saveProgress("/second.mkv", 300, 3600);
    await vi.advanceTimersByTimeAsync(5000);
    expect(api.post.mock.calls.at(-1)?.[1]).toEqual({ items: {
      "/first.mkv": { time: 120, duration: 3600, at: expect.any(Number) },
      "/second.mkv": { time: 300, duration: 3600, at: expect.any(Number) },
    } });
    expect(progress.recentProgress()).toHaveLength(2);
  });

  it("migrates legacy browser progress after the initial signed-out startup", async () => {
    localStorage.setItem("ppeelist:progress", JSON.stringify({ "/legacy.mkv": privateEntry }));
    vi.resetModules();
    progress = await import("./progress");
    progress.syncProgress(null);
    await signIn();
    expect(api.post.mock.calls.at(-1)?.[1]).toEqual({ items: { "/legacy.mkv": privateEntry } });
    expect(progress.getProgress("/legacy.mkv")).toEqual(privateEntry);
  });

  it("keeps an existing owner's offline copy on the first same-account startup", async () => {
    localStorage.setItem("ppeelist:progress", JSON.stringify({ "/offline.mkv": privateEntry }));
    localStorage.setItem("ppeelist:progress-owner", "A");
    vi.resetModules();
    progress = await import("./progress");
    progress.syncProgress(null);
    await signIn();
    expect(progress.getProgress("/offline.mkv")).toEqual(privateEntry);
  });

  it("does not let A's delayed undo restore entries into B", async () => {
    await signIn();
    progress.saveProgress("/private-A.mkv", 120, 3600);
    const undo = progress.clearProgress(["/private-A.mkv"]);
    await signIn("B");
    undo();
    await vi.advanceTimersByTimeAsync(5000);
    expect(progress.recentProgress()).toEqual([]);
    expect(api.post.mock.calls).toEqual([]);
  });

  it("matches UTF-8 FNV-1a hashes and scrubs leaked private paths on pull", async () => {
    const { isAdultPath, pathHash64 } = await import("../api/adult");
    expect(pathHash64("/115/Yello")).toBe("84254c15253c8adb");
    expect(pathHash64("/115/Yello/长视频")).toBe("e1f57fce42b1c6a2");

    localStorage.setItem("ppeelist:progress", JSON.stringify({
      "/115/Yello/长视频/secret.mp4": privateEntry,
      "/115/影视库/Dune.mkv": privateEntry,
    }));
    localStorage.setItem("ppeelist:progress-owner", "A");
    vi.resetModules();
    progress = await import("./progress");
    progress.syncProgress(null);
    api.get.mockResolvedValueOnce({
      items: { "/115/影视库/Dune.mkv": privateEntry },
      exclude_hashes: ["e1f57fce42b1c6a2"],
    });
    await signIn();

    expect(progress.getProgress("/115/Yello/长视频/secret.mp4")).toBeUndefined();
    expect(progress.getProgress("/115/影视库/Dune.mkv")).toEqual(privateEntry);
    expect(isAdultPath("/115/Yello/长视频/anything.mp4")).toBe(true);
    expect(JSON.parse(localStorage.getItem("ppeelist:progress") ?? "{}")).not.toHaveProperty("/115/Yello/长视频/secret.mp4");

    progress.saveProgress("/115/Yello/长视频/another.mp4", 200, 3600);
    expect(progress.getProgress("/115/Yello/长视频/another.mp4")).toBeUndefined();
  });
});

describe("durable progress delivery", () => {
  it("resends unacknowledged progress after a reload for the same account", async () => {
    await signIn("1:A");
    progress.saveProgress("/resume.mkv", 120, 3600);
    // A new page starts before the timer delivers the queued update.
    progress.syncProgress(null);
    vi.resetModules();
    progress = await import("./progress");
    await signIn("2:B");
    expect(api.post).not.toHaveBeenCalled();
    await signIn("1:A");
    expect(api.post.mock.calls.at(-1)?.[1]).toEqual({ items: {
      "/resume.mkv": { time: 120, duration: 3600, at: expect.any(Number) },
    } });
  });

  it("flushes after five seconds even if playback keeps updating", async () => {
    await signIn();
    progress.saveProgress("/playing.mkv", 100, 3600);
    await vi.advanceTimersByTimeAsync(4000);
    progress.saveProgress("/playing.mkv", 104, 3600);
    await vi.advanceTimersByTimeAsync(1000);
    expect(api.post.mock.calls.at(-1)?.[1]).toEqual({ items: {
      "/playing.mkv": { time: 104, duration: 3600, at: expect.any(Number) },
    } });
  });

  it("sends no more than 500 entries per upload and drains the remainder", async () => {
    await signIn();
    for (let n = 0; n < 501; n++) progress.saveProgress(`/movie-${n}.mkv`, 120, 3600);
    await progress.flushProgress();
    expect(api.post.mock.calls.map(([, body]) => Object.keys(body.items).length)).toEqual([500, 1]);
  });

  it("does not lose a newer position when an older batch is acknowledged", async () => {
    await signIn();
    const old = deferred();
    api.post.mockReturnValueOnce(old.promise);
    progress.saveProgress("/playing.mkv", 100, 3600);
    const flushing = progress.flushProgress();
    vi.setSystemTime(Date.now() + 4000);
    progress.saveProgress("/playing.mkv", 104, 3600);
    old.resolve(empty);
    await flushing;
    await progress.flushProgress();
    expect(api.post.mock.calls.at(-1)?.[1]).toEqual({ items: {
      "/playing.mkv": { time: 104, duration: 3600, at: expect.any(Number) },
    } });
  });
});

describe("library watch status", () => {
  const show = { path: "/show", kind: "tv" as const, places: ["/show", "/show/S01", "/copy"], episode_counts: [2, 1] };

  it("counts distinct episodes across seasons, not aliases, editions or specials", () => {
    progress.saveProgress("/show/S01/S01E01.mp4", 100, 100);
    progress.saveProgress("/copy/S01E01.mkv", 100, 100);
    progress.saveProgress("/show/S00E01.mp4", 100, 100);
    const current = () => progress.watchStatusMap([show]).get(show.path);
    expect(current()).toEqual({ status: "watching", ratio: 1/3 });
    progress.saveProgress("/show/S01/第2集.mp4", 50, 100);
    expect(current()).toEqual({ status: "watching", ratio: .5 });
    progress.saveProgress("/show/S01/第2集.mp4", 100, 100);
    progress.saveProgress("/show/S02E01.mp4", 100, 100);
    expect(current()).toEqual({ status: "done", ratio: 1 });
  });

  it("never marks unknown episode counts complete, and preserves film completion", () => {
    progress.saveProgress("/show/S01/S01E01.mp4", 100, 100);
    progress.saveProgress("/film/a.mp4", 100, 100);
    const map = progress.watchStatusMap([{ ...show, episode_counts: undefined }, { path: "/film", kind: "movie" }]);
    expect(map.get(show.path)).toEqual({ status: "watching", ratio: 0 });
    expect(map.get("/film")).toEqual({ status: "done", ratio: 1 });
  });
});

describe("continue watching series merge", () => {
  it("merges unfinished episodes of the same TV series into one card and keeps distinct movies separate", () => {
    const dexter = { id: 1405, kind: "tv" as const, path: "/115/剧集/嗜血法医" };
    const dune1 = { id: 438631, kind: "movie" as const, path: "/115/电影/沙丘" };
    const dune2 = { id: 693134, kind: "movie" as const, path: "/115/电影/沙丘2" };

    const entries = [
      { path: "/115/剧集/嗜血法医/Season 2/嗜血法医 - S02E04 - 洞悉.mkv", groupKey: progress.continueGroupKey("/115/剧集/嗜血法医/Season 2/嗜血法医 - S02E04 - 洞悉.mkv", dexter), ep: "S02E04" },
      { path: "/115/剧集/嗜血法医/Season 2/嗜血法医 - S02E03 - 谎言.mkv", groupKey: progress.continueGroupKey("/115/剧集/嗜血法医/Season 2/嗜血法医 - S02E03 - 谎言.mkv", dexter), ep: "S02E03" },
      { path: "/115/剧集/嗜血法医/Season 1/嗜血法医 - S01E01 - 试播集.mkv", groupKey: progress.continueGroupKey("/115/剧集/嗜血法医/Season 1/嗜血法医 - S01E01 - 试播集.mkv", dexter), ep: "S01E01" },
      { path: "/115/电影/沙丘2/Dune.Part.Two.2024.mkv", groupKey: progress.continueGroupKey("/115/电影/沙丘2/Dune.Part.Two.2024.mkv", dune2), ep: "" },
      { path: "/115/电影/沙丘/Dune.2021.mkv", groupKey: progress.continueGroupKey("/115/电影/沙丘/Dune.2021.mkv", dune1), ep: "" },
    ];
    const merged = progress.dedupeContinueEntries(entries);
    expect(merged).toHaveLength(3);
    expect(merged[0].ep).toBe("S02E04");
    expect(merged[0].allPaths).toEqual([
      "/115/剧集/嗜血法医/Season 2/嗜血法医 - S02E04 - 洞悉.mkv",
      "/115/剧集/嗜血法医/Season 2/嗜血法医 - S02E03 - 谎言.mkv",
      "/115/剧集/嗜血法医/Season 1/嗜血法医 - S01E01 - 试播集.mkv",
    ]);
    expect(merged[1].path).toContain("沙丘2");
    expect(merged[2].path).toContain("沙丘/");
  });

  it("merges unmatched episodes across season folders by show directory and title prefix", () => {
    const p1 = "/115/剧集/嗜血法医/Season 2/嗜血法医 - S02E04.mkv";
    const p2 = "/115/剧集/嗜血法医/Season 1/嗜血法医 - S01E02.mkv";
    expect(progress.continueGroupKey(p1)).toBe(progress.continueGroupKey(p2));
    expect(progress.extractEpisodeLabel("嗜血法医 - S02E04.mkv")).toBe("S02E04");
    expect(progress.extractEpisodeLabel("某剧 第12集.mp4")).toBe("第12集");
  });

  it("clears and undoes all merged episode paths together", () => {
    progress.saveProgress("/show/S02E04.mkv", 120, 3000);
    progress.saveProgress("/show/S02E03.mkv", 240, 3000);
    const undo = progress.clearProgress(["/show/S02E04.mkv", "/show/S02E03.mkv"]);
    expect(progress.recentProgress()).toEqual([]);
    undo();
    expect(progress.recentProgress()).toHaveLength(2);
  });

  it("marks videos complete at 90% when duration is at least 5 minutes", () => {
    expect(progress.isPlaybackComplete(5400, 6000)).toBe(true);
    expect(progress.isPlaybackComplete(5300, 6000)).toBe(false);
    expect(progress.isPlaybackComplete(180, 200)).toBe(true);
    expect(progress.isPlaybackComplete(170, 200)).toBe(false);
    progress.saveProgress("/movie.mkv", 5450, 6000);
    expect(progress.watched("/movie.mkv")).toBe(1);
    expect(progress.resumeAt("/movie.mkv")).toBe(0);
  });

  it("upgrades passive approx entries when exact progress arrives", async () => {
    const now = Date.now();
    api.get
      .mockResolvedValueOnce({
        items: {
          "/show/S01E01.mkv": { time: 60, duration: 2400, at: now, via: "SenPlayer", approx: true },
        },
      })
      .mockResolvedValueOnce({
        items: {
          "/show/S01E01.mkv": { time: 872, duration: 2400, at: now - 500, via: "VidHub", approx: false },
        },
      });
    await signIn("admin");
    expect(progress.getProgress("/show/S01E01.mkv")).toMatchObject({ time: 60, via: "SenPlayer", approx: true });
    await progress.pullProgress();
    expect(progress.getProgress("/show/S01E01.mkv")).toMatchObject({ time: 872, via: "VidHub", approx: false });
  });
});
