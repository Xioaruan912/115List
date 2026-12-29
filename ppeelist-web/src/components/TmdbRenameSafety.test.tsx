import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { organize } from "../api/organize";
import { posters } from "../api/posters";
import { tmdbRename } from "../api/rename";
import { resources } from "../api/resources";
import * as actions from "../lib/actions";
import { useToasts } from "../stores/toast";
import { RenameNudge } from "./RenameNudge";
import { TmdbRename } from "./TmdbRename";

const targets = [{ path: "/demo", only: ["Thumbs.db", "title.mkv"] }];
beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.spyOn(tmdbRename, "plan").mockResolvedValue({ subject: null, items: [
    { kind: "junk", old: "Thumbs.db", action: "delete" },
    { kind: "video", old: "title.mkv", new: "Show.mkv", matched_by: "file" },
  ] });
  vi.spyOn(tmdbRename, "recovery").mockResolvedValue({items:[]});
  vi.spyOn(tmdbRename, "finish").mockResolvedValue(undefined);
  vi.spyOn(actions, "reload").mockResolvedValue(undefined);
  useToasts.setState({ toasts: [] });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it.each([false, true])("starts with delete off and reflects server undoability (%s)", async undoable => {
  const apply = vi.spyOn(tmdbRename, "apply").mockResolvedValue({ results: [{ old: "title.mkv", new: "Show.mkv", undoable }], path: "/demo" });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><TmdbRename targets={targets} onClose={() => {}} /></QueryClientProvider>);
  const deletion = await screen.findByRole("button", { name: /删除（整理撤销无法恢复）/ });
  expect(deletion.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(screen.getByRole("button", { name: "整理 1 项" }));
  await waitFor(() => expect(useToasts.getState().toasts.length).toBe(1));
  expect(apply).toHaveBeenCalledTimes(1);
  expect(apply.mock.calls[0][2]).toEqual([{ old: "title.mkv", new: "Show.mkv", into: undefined }]);
  expect(Boolean(useToasts.getState().toasts[0].action)).toBe(undoable);
});

it("applies only rows authorized by the persisted plan and resumes the intermediate state", async () => {
  vi.mocked(tmdbRename.plan).mockResolvedValue({ subject: null, recovery: { id: "plan-id", rows: ["title.mkv"] }, items: [
    { kind: "junk", old: "Thumbs.db", action: "delete" },
    { kind: "video", old: "title.mkv", new: "Show.mkv", into:"existing" },
  ] });
  const initial = { id: "plan-id", path: "/demo", updated:"2026-01-01T00:00:00Z",
    rows:[{old:"title.mkv",new:"Show.mkv",into:"existing",state:"intermediate" as const}] };
  const start = vi.spyOn(tmdbRename, "applyRecovery").mockResolvedValue(initial);
  const legacy = vi.spyOn(tmdbRename, "apply");
  const next = vi.spyOn(tmdbRename, "continueRecovery").mockResolvedValue({...initial, rows:[{...initial.rows[0],state:"done"}]});
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><TmdbRename targets={targets} onClose={() => {}} /></QueryClientProvider>);
  const deletion = await screen.findByRole("button", { name: /删除（整理撤销无法恢复）/ });
  expect((deletion as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", {name:"整理 1 项"}));
  const resume = await screen.findByRole("button", {name:"复核并继续"});
  expect(start).toHaveBeenCalledWith("plan-id",["title.mkv"],"");
  expect(legacy).not.toHaveBeenCalled();
  fireEvent.click(resume);
  await waitFor(() => expect(screen.getByText("title.mkv：整理已完成")).toBeDefined());
  expect(next).toHaveBeenCalledWith("plan-id","resume","");
});

it("withholds folder rename while waiting for season selection and updates child reload paths on parent rename", async () => {
  vi.spyOn(organize, "pending").mockResolvedValue({ names: [], done: [], self: "pending" });
  vi.spyOn(organize, "recent").mockResolvedValue({ items: [], active: [] });
  const mark = vi.spyOn(organize, "mark").mockResolvedValue(null);
  vi.spyOn(posters, "seasons").mockResolvedValue([
    { season: 1, name: "第 1 季", episodes: 12, year: 2020, poster: "" },
    { season: 2, name: "第 2 季", episodes: 12, year: 2022, poster: "" },
  ]);
  vi.spyOn(tmdbRename, "tree").mockResolvedValue({ folders: [{ path: "/lib/Show.Pack", depth: 0 }, { path: "/lib/Show.Pack/Season 1", depth: 1 }] });
  vi.mocked(tmdbRename.plan).mockImplementation(async (path, _pw, _only, season) => {
    if (path === "/lib/Show.Pack") {
      return {
        subject: { kind: "tv", id: 77, title: "某剧", year: 2020, poster: "" },
        items: [{ kind: "folder", old: "Show.Pack", new: "某剧 (2020)" }],
      };
    }
    if (!season) {
      return {
        subject: { kind: "tv", id: 77, title: "某剧", year: 2020, poster: "" },
        need: "season",
        inherited: true,
        items: [
          { kind: "folder", old: "Season 1", new: "某剧 (2020)" },
          { kind: "video", old: "01.mkv", reason: "pick-season" },
        ],
      };
    }
    return {
      subject: { kind: "tv", id: 77, title: "某剧", year: 2020, poster: "", season },
      season,
      inherited: true,
      items: [
        { kind: "folder", old: "Season 1", new: "某剧 第二季 (2022)" },
        { kind: "video", old: "01.mkv", new: "某剧 - S02E01.mkv", season: 2, episode: 1 },
      ],
    };
  });
  vi.spyOn(tmdbRename, "apply").mockImplementation(async (path, _pw, items, folder) => {
    if (folder) {
      const parentDir = path.slice(0, path.lastIndexOf("/"));
      return { results: [{ old: path.slice(path.lastIndexOf("/") + 1), new: folder, undoable: true }], path: `${parentDir}/${folder}` };
    }
    return { results: items.map(it => ({ old: it.old, new: it.new, undoable: true })), path };
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><TmdbRename targets={[{ path: "/lib/Show.Pack" }]} onClose={() => {}} /></QueryClientProvider>);
  await screen.findByText(/这部剧有好几季/);
  // Before picking a season, only the parent folder (1 item) is selectable; child folder is withheld.
  expect(screen.getByRole("button", { name: "整理 1 项" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /第 2 季/ }));
  await screen.findByRole("button", { name: "整理 3 项" });
  fireEvent.click(screen.getByRole("button", { name: "整理 3 项" }));
  await waitFor(() => expect(mark).toHaveBeenCalled());
  const markedPaths = mark.mock.calls[0][0];
  expect(markedPaths).toContain("/lib/某剧 (2020)");
  expect(markedPaths).toContain("/lib/某剧 (2020)/某剧 第二季 (2022)");
  expect(markedPaths).not.toContain("/lib/Show.Pack/Season 1");
  expect(markedPaths).not.toContain("/lib/Show.Pack/某剧 第二季 (2022)");
  const reloadedPaths = vi.mocked(actions.reload).mock.calls.map(c => c[0]);
  expect(reloadedPaths).not.toContain("/lib/Show.Pack/Season 1");
  expect(reloadedPaths).not.toContain("/lib/Show.Pack/某剧 第二季 (2022)");
  expect(reloadedPaths).toContain("/lib/某剧 (2020)/某剧 第二季 (2022)");
});

it("renders RenameNudge warning banner when auto-organize deferred a folder to a person", async () => {
  vi.spyOn(organize, "pending").mockResolvedValue({ names: [], done: [], self: "" });
  vi.spyOn(resources, "list").mockResolvedValue({ enabled: true, sites: [], auto_organize: true });
  vi.spyOn(organize, "recent").mockResolvedValue({
    active: [],
    items: [{ path: "/lib/某剧", at: new Date().toISOString(), done: false, why: "person", need: "pick-season" }],
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><RenameNudge path="/lib/某剧" items={[]} /></QueryClientProvider>);
  expect(await screen.findByText(/自动整理没做完：要你选这是第几季/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "整理" })).toBeTruthy();
});

it("keeps completion summary sheet mounted when root folder transitions to done and suppresses redundant parent unwrap over child up", async () => {
  let selfState: "" | "done" = "";
  vi.spyOn(organize, "pending").mockImplementation(async () => ({ names: [], done: [], self: selfState }));
  vi.spyOn(organize, "recent").mockResolvedValue({ items: [], active: [] });
  vi.spyOn(organize, "mark").mockImplementation(async () => { selfState = "done"; return null; });
  vi.spyOn(tmdbRename, "tree").mockResolvedValue({
    folders: [
      { path: "/lib/鬼灭之刃 (2019)", depth: 0 },
      { path: "/lib/鬼灭之刃 (2019)/1080P 多语", depth: 1 },
    ],
  });
  vi.mocked(tmdbRename.plan).mockImplementation(async path => {
    if (path === "/lib/鬼灭之刃 (2019)") {
      return {
        subject: { kind: "tv", id: 85937, title: "鬼灭之刃", year: 2019, poster: "" },
        items: [{ kind: "unwrap", old: "1080P 多语", action: "unwrap" }],
      };
    }
    return {
      subject: { kind: "tv", id: 85937, title: "鬼灭之刃", year: 2019, poster: "" },
      inherited: true,
      items: [
        { kind: "up", old: "鬼灭之刃 第一季 (2019)", action: "up" },
        { kind: "up", old: "鬼灭之刃 第二季 (2021)", action: "up" },
      ],
    };
  });
  const apply = vi.spyOn(tmdbRename, "apply").mockResolvedValue({ results: [{ old: "x", new: "x", undoable: true }], path: "/lib/鬼灭之刃 (2019)" });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><TmdbRename targets={[{ path: "/lib/鬼灭之刃 (2019)" }]} onClose={() => {}} /></QueryClientProvider>);
  // Redundant parent unwrap is suppressed because child has 'up' rows -> exactly 2 items.
  const btn = await screen.findByRole("button", { name: "整理 2 项" });
  fireEvent.click(btn);
  // Completion '完成' button stays mounted instead of flashing '已经整理好了'.
  expect(await screen.findByRole("button", { name: "完成" })).toBeTruthy();
  expect(screen.queryByText("仍要重新整理")).toBeNull();
  expect(apply).toHaveBeenCalledTimes(2);
});

it("does not mark a parent season folder organized on preview when a child subfolder still has doable items", async () => {
  const mark = vi.spyOn(organize, "mark").mockResolvedValue(null);
  vi.spyOn(tmdbRename, "tree").mockResolvedValue({
    folders: [
      { path: "/lib/无敌少侠 (2021)/无敌少侠 第三季 (2025)", depth: 0 },
      { path: "/lib/无敌少侠 (2021)/无敌少侠 第三季 (2025)/Invincible - Season 3", depth: 1 },
    ],
  });
  vi.mocked(tmdbRename.plan).mockImplementation(async path => {
    if (path.endsWith("Invincible - Season 3")) {
      return {
        subject: { kind: "tv", id: 95557, title: "无敌少侠", year: 2021, poster: "" },
        inherited: true,
        items: [{ kind: "video", old: "Invincible - S03E01.mkv", new: "无敌少侠 - S03E01.mkv", season: 3, episode: 1 }],
      };
    }
    return {
      subject: { kind: "tv", id: 95557, title: "无敌少侠", year: 2021, poster: "" },
      items: [{ kind: "folder", old: "无敌少侠 第三季 (2025)", reason: "same" }],
    };
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><TmdbRename targets={[{ path: "/lib/无敌少侠 (2021)/无敌少侠 第三季 (2025)" }]} onClose={() => {}} /></QueryClientProvider>);
  await screen.findByRole("button", { name: "整理 1 项" });
  expect(mark).not.toHaveBeenCalled();
});
