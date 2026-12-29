import { useProfiles } from "../stores/profiles";
import { useSession } from "../stores/session";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as fs from "../api/fs";
import { organize } from "../api/organize";
import { posters } from "../api/posters";
import { resources, type ResourceHit } from "../api/resources";
import { share115 } from "../api/share115";
import { toast } from "../stores/toast";
import { ResourceFinder } from "./ResourceFinder";

const hits: ResourceHit[] = [
  { id: "1", kind: "115", title: "山海 中字", url: "https://example.com/share", source: "盘搜" },
  { id: "2", kind: "magnet", title: "山海 中文字幕", url: "magnet:?xt=2", source: "BT", size: 200 },
  { id: "3", kind: "magnet", title: "山海 原声", url: "magnet:?xt=3", source: "BT", size: 100 },
];

function mount(direct = true) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(["watchlist", useSession.getState().me?.id, useProfiles.getState().activeId], { items: [] });
  client.setQueryData(["resources"], { folder: "/电影", sites: [], enabled: true, direct_search: direct });
  render(<QueryClientProvider client={client}><ResourceFinder initialQuery="山海" onClose={vi.fn()} /></QueryClientProvider>);
}

beforeEach(() => {
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
  vi.spyOn(resources, "search").mockResolvedValue({ items: hits, sources: [] });
  vi.spyOn(posters, "search").mockResolvedValue({ query: "山海", results: [] });
  vi.spyOn(fs, "mkdir").mockResolvedValue(null);
  vi.spyOn(fs, "offlineTools").mockResolvedValue(["115 Cloud"]);
  vi.spyOn(fs, "offlineDownload").mockImplementation(async (_dir, urls) => ({ receipt: {
    requested: urls.length, accepted: urls.length, unconfirmed: 0, not_attempted: 0, share_links: 0, share_items: 0, tasks: urls.length,
  }}));
  vi.spyOn(fs, "remove").mockResolvedValue(null);
  vi.spyOn(organize, "mark").mockResolvedValue(null);
});

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("combines source and subtitle filters and submits only the visible selection", async () => {
  mount();
  fireEvent.click(await screen.findByText("多选"));
  fireEvent.click(screen.getByLabelText("勾选 山海 原声"));
  fireEvent.click(screen.getByText("磁力 2"));
  expect(screen.getByText("保存 0 项")).toBeTruthy();
  fireEvent.click(screen.getByText("只看中字"));
  expect(screen.queryByText("山海 原声")).toBeNull();
  expect(screen.queryByText("山海 中字")).toBeNull();
  fireEvent.click(screen.getByLabelText("勾选 山海 中文字幕"));
  fireEvent.click(screen.getByText("保存 1 项"));
  await waitFor(() => expect(fs.offlineDownload).toHaveBeenCalledWith("/电影/山海", [hits[1].url], "115 Cloud", "delete_on_upload_succeed", true));
  expect((await screen.findByLabelText("已提交 山海 中文字幕") as HTMLButtonElement).disabled).toBe(true);
});

it("sends the selected share directory and does not mark the whole share saved", async () => {
  const snap = { title: "山海", password: "", code: "abc", count: 1 };
  vi.spyOn(share115, "peek").mockImplementation(async (_link, _path, dir) => ({
    ...snap, items: dir ? [{ name: "正片.mkv", id: "file", is_dir: false, size: 100 }] : [{ name: "第一季", id: "season", is_dir: true, size: 0 }],
  }));
  vi.spyOn(share115, "save").mockResolvedValue({ saved: 1 });
  mount();
  fireEvent.click(await screen.findByLabelText("选文件 山海 中字"));
  fireEvent.click(await screen.findByText("第一季"));
  fireEvent.click(await screen.findByLabelText("勾选 正片.mkv"));
  fireEvent.click(screen.getByText("秒存 1 项"));
  await waitFor(() => expect(share115.save).toHaveBeenCalledWith(hits[0].url, "/电影/山海", ["file"], "season"));
  expect((await screen.findByLabelText("秒存 山海 中字") as HTMLButtonElement).disabled).toBe(false);
});

it("opens paste tools instead of waiting for a disabled search", async () => {
  mount(false);
  expect(await screen.findByLabelText("粘贴磁力")).toBeTruthy();
  expect(resources.search).not.toHaveBeenCalled();
  expect(screen.queryByLabelText("正在搜索")).toBeNull();
});

it("distinguishes unavailable sources from empty results and retries", async () => {
  vi.mocked(resources.search).mockResolvedValueOnce({ items: [], sources: [{ id: "a", name: "A", count: 0, error: "timeout" }] });
  mount();
  fireEvent.click(await screen.findByText("资源站暂不可用，重试"));
  expect(await screen.findByText("多选")).toBeTruthy();
});

it("uses the receipt to mark the accepted prefix and select only the unattempted suffix", async () => {
  const info = vi.spyOn(toast, "error");
  vi.mocked(fs.offlineDownload).mockResolvedValueOnce({ receipt: {
    requested: 3, accepted: 1, share_links: 1, share_items: 3, tasks: 0, unconfirmed: 1, not_attempted: 1,
  }});
  mount();
  fireEvent.click(await screen.findByText("多选"));
  for (const hit of hits) fireEvent.click(screen.getByLabelText("勾选 " + hit.title));
  fireEvent.click(screen.getByText("保存 3 项"));
  await screen.findByText("保存 1 项");
  expect(info).toHaveBeenCalledWith("已受理 1 条，未确认 1 条，未尝试 1 条", expect.stringContaining("/电影/山海"));
  const submitted = vi.mocked(fs.offlineDownload).mock.calls[0][1];
  expect(submitted).toHaveLength(3);
  const row = (url: string) => screen.getByLabelText("勾选 " + hits.find(h => h.url === url)!.title) as HTMLButtonElement;
  expect(row(submitted[0]).disabled).toBe(true);
  expect(row(submitted[1]).getAttribute("aria-pressed")).toBe("false");
  expect(row(submitted[2]).getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(screen.getByText("保存 1 项"));
  await waitFor(() => expect(fs.offlineDownload).toHaveBeenCalledTimes(2));
  expect(vi.mocked(fs.offlineDownload).mock.calls[1][1]).toEqual([submitted[2]]);
  expect(fs.remove).not.toHaveBeenCalled();
});

it.each(["timeout", "legacy", "invalid"])("keeps the target and avoids claiming success for %s", async mode => {
  const info = vi.spyOn(toast, "error");
  if (mode === "timeout") vi.mocked(fs.offlineDownload).mockRejectedValueOnce(new Error("timeout"));
  else vi.mocked(fs.offlineDownload).mockResolvedValueOnce(mode === "legacy" ? {} : { receipt: {
    requested: 1, accepted: 1, share_links: 0, share_items: 0, tasks: 1, unconfirmed: 1, not_attempted: 0,
  }});
  mount();
  fireEvent.click(await screen.findByLabelText("离线 山海 原声"));
  await waitFor(() => expect(info).toHaveBeenCalledWith("没有确认提交结果", expect.stringContaining("/电影/山海")));
  expect(fs.mkdir).toHaveBeenCalled();
  expect(fs.remove).not.toHaveBeenCalled();
  expect(organize.mark).not.toHaveBeenCalled();
  expect(screen.queryByLabelText("已提交 山海 原声")).toBeNull();
});

it("never removes a target when the selective 115 transfer times out", async () => {
  const info = vi.spyOn(toast, "error");
  vi.spyOn(share115, "peek").mockResolvedValue({ title: "山海", password: "", code: "abc", count: 1,
    items: [{ name: "正片.mkv", id: "file", is_dir: false, size: 100 }] });
  vi.spyOn(share115, "save").mockRejectedValue(new Error("timeout"));
  mount();
  fireEvent.click(await screen.findByLabelText("选文件 山海 中字"));
  fireEvent.click(await screen.findByLabelText("勾选 正片.mkv"));
  fireEvent.click(screen.getByText("秒存 1 项"));
  await waitFor(() => expect(info).toHaveBeenCalledWith("没有确认提交结果", expect.stringContaining("/电影/山海")));
  expect(fs.remove).not.toHaveBeenCalled();
  expect(organize.mark).not.toHaveBeenCalled();
  expect((screen.getByText("秒存 0 项") as HTMLButtonElement).disabled).toBe(true);
});

it("renders TMDB candidate thumbnails, locks exact work, and switches to raw keyword search", async () => {
  vi.mocked(posters.search).mockResolvedValue({
    query: "幸福",
    results: [
      { kind: "tv", id: 135340, title: "幸福", original: "해피니스", year: 2021, cat: "tv", region: "日韩", rating: 8.1, poster: "/p1.jpg" },
      { kind: "movie", id: 1402, title: "当幸福来敲门", original: "The Pursuit of Happyness", year: 2006, cat: "movie", region: "欧美", rating: 7.9, poster: "/p2.jpg" },
    ],
  });
  vi.mocked(resources.search).mockResolvedValue({ items: [], sources: [] });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(["watchlist", useSession.getState().me?.id, useProfiles.getState().activeId], { items: [] });
  client.setQueryData(["resources"], { folder: "/影视库", sites: [], enabled: true, direct_search: true });
  render(<QueryClientProvider client={client}><ResourceFinder initialQuery="幸福" onClose={vi.fn()} /></QueryClientProvider>);

  expect(await screen.findByLabelText("锁定作品 幸福 2021")).toBeTruthy();
  expect(screen.getByText("해피니스")).toBeTruthy();
  expect(screen.getByLabelText("锁定作品 当幸福来敲门 2006")).toBeTruthy();
  await waitFor(() => expect(resources.search).toHaveBeenCalledWith("幸福", { kind: "tv", tmdb_id: 135340, year: 2021 }));

  fireEvent.click(screen.getByLabelText("锁定作品 当幸福来敲门 2006"));
  await waitFor(() => expect(resources.search).toHaveBeenCalledWith("幸福", { kind: "movie", tmdb_id: 1402, year: 2006 }));

  fireEvent.click(screen.getByRole("button", { name: "仅搜原词" }));
  await waitFor(() => expect(resources.search).toHaveBeenCalledWith("幸福", { raw: true }));
});

it("routes cross-season single and multi-select saves into separate season folders", async () => {
  const seasonHits: ResourceHit[] = [
    { id: "s3", kind: "magnet", title: "Invincible S03 Season 3 1080p", url: "magnet:?xt=urn:btih:s3", source: "BT", size: 300 },
    { id: "s4", kind: "magnet", title: "Invincible S04 Season 4 1080p", url: "magnet:?xt=urn:btih:s4", source: "BT", size: 400 },
  ];
  vi.mocked(resources.search).mockResolvedValue({ items: seasonHits, sources: [] });
  vi.mocked(posters.search).mockResolvedValue({ query: "Invincible", results: [] });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(["watchlist", useSession.getState().me?.id, useProfiles.getState().activeId], { items: [] });
  client.setQueryData(["resources"], { folder: "/影视库", sites: [], enabled: true, direct_search: true });
  render(
    <QueryClientProvider client={client}>
      <ResourceFinder initialQuery="Invincible" base="/影视库/无敌少侠 (2021)" folder="无敌少侠 第三季 (2025)" onClose={vi.fn()} />
    </QueryClientProvider>,
  );

  fireEvent.click(await screen.findByText("多选"));
  fireEvent.click(screen.getByLabelText("勾选 Invincible S03 Season 3 1080p"));
  fireEvent.click(screen.getByLabelText("勾选 Invincible S04 Season 4 1080p"));
  fireEvent.click(screen.getByText("保存 2 项"));

  await waitFor(() => expect(fs.offlineDownload).toHaveBeenCalledTimes(2));
  expect(vi.mocked(fs.offlineDownload).mock.calls[0][0]).toBe("/影视库/无敌少侠 (2021)/无敌少侠 第三季 (2025)");
  expect(vi.mocked(fs.offlineDownload).mock.calls[0][1]).toEqual([seasonHits[0].url]);
  expect(vi.mocked(fs.offlineDownload).mock.calls[1][0]).toBe("/影视库/无敌少侠 (2021)/无敌少侠 第四季");
  expect(vi.mocked(fs.offlineDownload).mock.calls[1][1]).toEqual([seasonHits[1].url]);
});
