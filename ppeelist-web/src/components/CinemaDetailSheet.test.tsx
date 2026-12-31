import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { libraryExtra } from "../api/libraryExtra";
import type { LibraryItem } from "../api/posters";
import { useSession } from "../stores/session";
import { CinemaDetailSheet } from "./CinemaDetailSheet";

vi.mock("../api/libraryExtra", () => ({
  libraryExtra: {
    meta: vi.fn(),
    person: vi.fn(),
    studio: vi.fn(),
    external: vi.fn(),
  },
}));
vi.mock("../api/series", () => ({ series: vi.fn().mockResolvedValue({ series: null, films: null }) }));
vi.mock("../api/fs", () => ({ listDir: vi.fn().mockResolvedValue({ content: [{ name: "Interstellar.2014.2160p.mkv", is_dir: false, size: 1024 }] }) }));
vi.mock("../api/follow", () => ({ follow: { list: vi.fn().mockResolvedValue({ items: [] }) } }));
vi.mock("../hooks/useResourceRoot", () => ({ useResourceRoot: () => ({ folder: "/影视库", enabled: true }) }));
vi.mock("../hooks/useLibraryScope", () => ({
  useLibraryScope: () => ({ enabled: true, paths: ["/影视库", "/115/影视库"], known: true, has: () => true }),
}));
vi.mock("./SeriesPanel", () => ({ cnNumeral: String, Strip: "div" }));
vi.mock("./Sheet", () => ({ Sheet: ({ open, children }: { open: boolean; children: React.ReactNode }) => open ? <section>{children}</section> : null }));
vi.mock("./Menu", () => ({
  Menu: ({ open, entries }: { open: boolean; entries: { label?: string; run?: () => void }[] }) =>
    open ? <div>{entries.filter(e => e.label).map(e => <button key={e.label} onClick={e.run}>{e.label}</button>)}</div> : null,
}));

const baseItem: LibraryItem = {
  kind: "movie",
  id: 157336,
  title: "星际穿越",
  year: 2014,
  rating: 8.4,
  region: "欧美",
  genres: ["科幻", "冒险"],
  path: "/影视库/星际穿越 (2014)",
  at: 1000,
};

const simItem: LibraryItem = {
  kind: "movie",
  id: 27205,
  title: "盗梦空间",
  year: 2010,
  rating: 8.4,
  region: "欧美",
  genres: ["科幻", "动作"],
  path: "/影视库/盗梦空间 (2010)",
  at: 900,
};

beforeEach(() => {
  useSession.setState({ me: { id: 1, username: "admin", base_path: "/", role: 2, disabled: false, permission: 65535, otp: false } });
  vi.mocked(libraryExtra.meta).mockResolvedValue({
    kind: "movie",
    id: 157336,
    runtime: 169,
    region: "欧美",
    directors: [{ id: 525, name: "克里斯托弗·诺兰", job: "导演" }],
    cast: [{ id: 10297, name: "马修·麦康纳", role: "库珀" }],
    studios: [
      { kind: "company", id: 41077, name: "A24", logo: "/ppeelist/poster/w185/a24.png", curated: true },
      { kind: "company", id: 174, name: "华纳兄弟", original_name: "Warner Bros. Pictures", curated: true },
    ],
    trailer: { key: "zSWdZVtXT7E", site: "YouTube", name: "Official Trailer", type: "Trailer", official: true },
    recommendations: [27205],
  });
  vi.mocked(libraryExtra.person).mockResolvedValue({
    id: 525,
    name: "克里斯托弗·诺兰",
    known_for: "Directing",
    in_library: [simItem],
    missing: [{ kind: "movie", id: 872585, title: "奥本海默", year: 2023 }],
  });
  vi.mocked(libraryExtra.studio).mockResolvedValue({
    kind: "company",
    id: 41077,
    name: "A24",
    origin_country: "US",
    in_library: [baseItem],
    missing: [{ kind: "movie", id: 493922, title: "遗传厄运", year: 2018, poster: "/ppeelist/poster/w342/hereditary.jpg" }],
  });
  vi.mocked(libraryExtra.external).mockResolvedValue({
    stream_url: "https://example.com/play",
    hls_url: "https://example.com/hls",
    iina_url: "iina://weblink?url=https%3A%2F%2Fexample.com%2Fplay",
    infuse_url: "infuse://x-callback-url/play?url=https%3A%2F%2Fexample.com%2Fplay",
    vidhub_url: "open-vidhub://x-callback-url/open?url=https%3A%2F%2Fexample.com%2Fplay",
    senplayer_url: "senplayer://x-callback-url/play?url=https%3A%2F%2Fexample.com%2Fplay",
    potplayer_url: "potplayer://https://example.com/play",
    vlc_url: "vlc://https://example.com/play",
    mpv_url: "mpv://play/abc",
  });
});

afterEach(cleanup);

it("renders studio strip, studio filmography wall, director/cast strip, person filmography, inline trailer, external player menu, and similar titles", async () => {
  const onFilterStudio = vi.fn();
  const a24Item: LibraryItem = {
    kind: "movie",
    id: 545611,
    title: "瞬息全宇宙",
    year: 2022,
    rating: 7.8,
    studios: ["A24"],
    path: "/影视库/瞬息全宇宙 (2022)",
    at: 850,
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <CinemaDetailSheet target={{ kind: "item", item: baseItem }} allItems={[baseItem, simItem, a24Item]} onClose={() => undefined} onOpenDir={() => undefined} onFilterStudio={onFilterStudio} />
    </QueryClientProvider>,
  );

  await screen.findByText("克里斯托弗·诺兰");
  expect(screen.getByText("169 分钟")).toBeTruthy();
  expect(screen.getByText("出品与发行")).toBeTruthy();
  expect(screen.getByText("A24")).toBeTruthy();
  expect(screen.getByText("库内相似推荐")).toBeTruthy();
  expect(screen.getByText("盗梦空间")).toBeTruthy();
  expect(screen.getByText("瞬息全宇宙")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: /A24/ }));
  await screen.findByText("A24 作品");
  expect(await screen.findByText("遗传厄运")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /在片库中筛选/ }));
  expect(onFilterStudio).toHaveBeenCalledWith("A24");

  fireEvent.click(screen.getByRole("button", { name: /看预告/ }));
  const trailerFrame = await screen.findByTitle("Official Trailer") as HTMLIFrameElement;
  expect(trailerFrame.getAttribute("referrerpolicy")).toBe("strict-origin-when-cross-origin");
  expect(trailerFrame.src).toContain("origin=");

  fireEvent.click(screen.getByRole("button", { name: /克里斯托弗·诺兰/ }));
  await screen.findByText("克里斯托弗·诺兰 的作品");
  expect(await screen.findByText("奥本海默")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: /外部播放/ }));
  await screen.findByText("复制直链地址");
  await screen.findByText("下载 .m3u 播放文件");
});

const show: LibraryItem = { ...baseItem, kind: "tv", path: "/影视库/某剧", title: "某剧" };
function mountSeries(cat: LibraryItem["cat"] = "tv") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>
    <CinemaDetailSheet target={{ kind: "item", item: { ...show, cat } }} allItems={[show]} onClose={vi.fn()} onOpenDir={vi.fn()} />
  </QueryClientProvider>);
}

it.each(["tv", "anime", "documentary"] as const)("keeps %s season controls and sends the selected file to every playback entry", async cat => {
  const { series } = await import("../api/series");
  const { useUi } = await import("../stores/ui");
  const openViewer = vi.spyOn(useUi.getState(), "openViewer").mockImplementation(() => {});
  const openDialog = vi.spyOn(useUi.getState(), "openDialog").mockImplementation(() => {});
  vi.mocked(libraryExtra.external).mockClear();
  vi.mocked(series).mockImplementation(async path => {
    const season = path === show.path ? 0 : path.endsWith("一") ? 1 : 2;
    return { series: {
      base: show, subject: show, season, root: "", extra: null,
      seasons: season ? [] : [1, 2].map(n => ({ season: n, name: String(n), episodes: 3, folder: n === 1 ? "季一" : "季二" })),
      episodes: season ? [{ episode: 1 }, { episode: 2, file: "02.mkv" }, { episode: 3, file: "03.mkv" }] : [],
    } };
  });
  mountSeries(cat);
  const episode = await screen.findByLabelText("选择集数");
  expect(episode.getAttribute("data-value")).toBe("/影视库/某剧/季一/02.mkv");
  fireEvent.click(screen.getByLabelText("选择季"));
  fireEvent.click(await screen.findByRole("button", { name: "第2季" }));
  const path = "/影视库/某剧/季二/03.mkv";
  fireEvent.click(await screen.findByLabelText("选择集数"));
  fireEvent.click(await screen.findByRole("button", { name: "第 3 集" }));
  fireEvent.click(screen.getByText("找字幕"));
  expect(openDialog).toHaveBeenCalledWith(expect.objectContaining({ path, kind: "subtitle-search" }));
  fireEvent.click(screen.getByText("立即播放"));
  expect(openViewer).toHaveBeenCalledWith("/影视库/某剧/季二", "03.mkv", null);
  fireEvent.click(screen.getByText("外部播放"));
  await screen.findByText("复制直链地址");
  expect(libraryExtra.external).toHaveBeenCalledExactlyOnceWith(path, "");
  expect(screen.getByLabelText("选择季")).toBeTruthy();
  fireEvent.click(screen.getByLabelText("更多操作"));
  expect(await screen.findByRole("button", { name: "打开目录" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "整理" })).toBeTruthy();
  openViewer.mockRestore();
  openDialog.mockRestore();
});

it("never requests a folder as an external video when there are no playable files", async () => {
  const { series } = await import("../api/series");
  const { listDir } = await import("../api/fs");
  vi.mocked(series).mockResolvedValue({ series: null });
  vi.mocked(listDir).mockResolvedValueOnce({ content: [], total: 0, write: true, provider: "115", readme: "", header: "" });
  vi.mocked(libraryExtra.external).mockClear();
  mountSeries();
  await screen.findByText("没有可播放的视频");
  expect(screen.queryByText("外部播放")).toBeNull();
  expect(libraryExtra.external).not.toHaveBeenCalled();
});

it("shows one inline failure and clears it on successful retry", async () => {
  vi.mocked(libraryExtra.external).mockRejectedValueOnce(new Error("no playable video found"));
  mountSeries();
  fireEvent.click(await screen.findByText("外部播放"));
  await screen.findByRole("alert");
  fireEvent.click(screen.getByText("外部播放"));
  await screen.findByText("复制直链地址");
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
});

it.each(["movie", "anime", "documentary"] as const)("passes the selected %s film version to subtitles and both playback actions", async cat => {
  const { series } = await import("../api/series");
  const { listDir } = await import("../api/fs");
  const { useUi } = await import("../stores/ui");
  const viewer = vi.spyOn(useUi.getState(), "openViewer").mockImplementation(() => {});
  const dialog = vi.spyOn(useUi.getState(), "openDialog").mockImplementation(() => {});
  vi.mocked(series).mockResolvedValue({ series: null });
  vi.mocked(listDir).mockResolvedValueOnce({
    content: ["4K.mkv", "HD.mkv"].map((name, i) => ({
      name, size: 2000-i, is_dir: false, modified: "", created: "", sign: "", thumb: "", type: 2, hashinfo: "",
    })),
    total: 2, provider: "115", readme: "", header: "", write: true,
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}>
    <CinemaDetailSheet target={{ kind: "item", item: { ...baseItem, cat } }} allItems={[baseItem]} onClose={vi.fn()} onOpenDir={vi.fn()} />
  </QueryClientProvider>);
  fireEvent.click(await screen.findByText("HD.mkv"));
  expect(screen.getByText("HD.mkv").closest("button")?.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(screen.getByText("找字幕"));
  const path = baseItem.path + "/HD.mkv";
  expect(dialog).toHaveBeenCalledWith(expect.objectContaining({path, kind: "subtitle-search"}));
  fireEvent.click(screen.getByText("立即播放"));
  expect(viewer).toHaveBeenCalledWith(baseItem.path, "HD.mkv", null);
  fireEvent.click(screen.getByText("外部播放"));
  await screen.findByText("复制直链地址");
  expect(libraryExtra.external).toHaveBeenLastCalledWith(path, "");
  viewer.mockRestore();
  dialog.mockRestore();
});

it("shows play CTA without a white skeleton while listing is pending and opens viewer once resolved", async () => {
  const { series } = await import("../api/series");
  const { listDir } = await import("../api/fs");
  const { useUi } = await import("../stores/ui");
  const viewer = vi.spyOn(useUi.getState(), "openViewer").mockImplementation(() => {});
  let resolveDir!: (val: { content: { name: string; is_dir: boolean; size: number }[] }) => void;
  vi.mocked(series).mockResolvedValue({ series: null });
  vi.mocked(listDir).mockImplementationOnce(() => new Promise(res => { resolveDir = res as typeof resolveDir; }) as never);

  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { container } = render(
    <QueryClientProvider client={client}>
      <CinemaDetailSheet target={{ kind: "item", item: baseItem }} allItems={[baseItem]} onClose={vi.fn()} onOpenDir={vi.fn()} />
    </QueryClientProvider>,
  );

  expect(container.querySelector(".detail-hero .skeleton")).toBeNull();
  const playBtn = screen.getByRole("button", { name: /立即播放/ });
  fireEvent.click(playBtn);
  expect(screen.getByRole("button", { name: /正在打开/ }).getAttribute("aria-busy")).toBe("true");
  expect(viewer).not.toHaveBeenCalled();

  resolveDir({ content: [{ name: "Spider-Man.2019.mkv", is_dir: false, size: 4096 }] });
  await waitFor(() => expect(viewer).toHaveBeenCalledWith(baseItem.path, "Spider-Man.2019.mkv", null));
  viewer.mockRestore();
});

it("keeps the variety month, quick selector and subtitle target in sync", async () => {
  const { series } = await import("../api/series");
  vi.mocked(series).mockResolvedValue({ series: {
    base: show, subject: show, season: 1, root: "", extra: null, seasons: [],
    episodes: [
      { episode: 1, air: "2024-01-01", file: "01.mkv" },
      { episode: 2, air: "2024-02-01", file: "02.mkv" },
    ],
  } });
  mountSeries("variety");
  fireEvent.click(await screen.findByRole("button", { name: "2024-02" }));
  expect(screen.getByLabelText("选择期数").getAttribute("data-value")).toBe(show.path + "/02.mkv");
  expect(screen.getByRole("button", { name: "2024-02" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByText("选期")).toBeTruthy();
  expect(screen.queryByText("选集")).toBeNull();
});

it("opens the right format when a collection contains equal movie and TV IDs", async () => {
  const { series } = await import("../api/series");
  vi.mocked(series).mockResolvedValue({ series: null });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}>
    <CinemaDetailSheet target={{ kind: "collection", name: "作品集", members: [baseItem, show] }}
      allItems={[baseItem, show]} onClose={vi.fn()} onOpenDir={vi.fn()} />
  </QueryClientProvider>);
  fireEvent.click(await screen.findByText(show.title));
  expect(await screen.findByRole("heading", { name: show.title })).toBeTruthy();
});

it("skips series query for standalone movies and skips listDir for single-file movies", async () => {
  const { series } = await import("../api/series");
  const { listDir } = await import("../api/fs");
  const { useUi } = await import("../stores/ui");
  const viewer = vi.spyOn(useUi.getState(), "openViewer").mockImplementation(() => {});
  const dialog = vi.spyOn(useUi.getState(), "openDialog").mockImplementation(() => {});

  vi.mocked(series).mockClear();
  vi.mocked(listDir).mockClear();
  const client1 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { unmount } = render(<QueryClientProvider client={client1}>
    <CinemaDetailSheet target={{ kind: "item", item: baseItem }} allItems={[baseItem]} onClose={vi.fn()} onOpenDir={vi.fn()} />
  </QueryClientProvider>);
  await screen.findByText("克里斯托弗·诺兰");
  expect(series).not.toHaveBeenCalled();
  expect(listDir).toHaveBeenCalledTimes(1);
  unmount();

  vi.mocked(series).mockClear();
  vi.mocked(listDir).mockClear();
  vi.mocked(libraryExtra.external).mockClear();
  const singleFileMovie: LibraryItem = {
    ...baseItem,
    file: true,
    path: "/影视库/星际穿越 (2014).mkv",
  };
  const client2 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client2}>
    <CinemaDetailSheet target={{ kind: "item", item: singleFileMovie }} allItems={[singleFileMovie]} onClose={vi.fn()} onOpenDir={vi.fn()} />
  </QueryClientProvider>);
  await screen.findByText("克里斯托弗·诺兰");
  expect(series).not.toHaveBeenCalled();
  expect(listDir).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("找字幕"));
  expect(dialog).toHaveBeenCalledWith(expect.objectContaining({ path: "/影视库/星际穿越 (2014).mkv", kind: "subtitle-search" }));
  fireEvent.click(screen.getByText("立即播放"));
  expect(viewer).toHaveBeenCalledWith("/影视库", "星际穿越 (2014).mkv", null);
  fireEvent.click(screen.getByText("外部播放"));
  await screen.findByText("复制直链地址");
  expect(libraryExtra.external).toHaveBeenCalledWith("/影视库/星际穿越 (2014).mkv", "");
  viewer.mockRestore();
  dialog.mockRestore();
});

it("toggles 外部播放 and 更多操作 closed on second click and gates owner-only mutations for sub-profiles", async () => {
  const { useProfiles } = await import("../stores/profiles");
  const client1 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { unmount } = render(<QueryClientProvider client={client1}>
    <CinemaDetailSheet target={{ kind: "item", item: baseItem }} allItems={[baseItem]} onClose={vi.fn()} onOpenDir={vi.fn()} />
  </QueryClientProvider>);
  await screen.findByText("克里斯托弗·诺兰");

  const extBtn = screen.getByRole("button", { name: /外部播放/ });
  fireEvent.click(extBtn);
  expect(await screen.findByText("复制直链地址")).toBeTruthy();
  fireEvent.click(extBtn);
  expect(screen.queryByText("复制直链地址")).toBeNull();

  const moreBtn = screen.getByLabelText("更多操作");
  fireEvent.click(moreBtn);
  expect(await screen.findByRole("button", { name: "更换封面" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "整理" })).toBeTruthy();
  fireEvent.click(moreBtn);
  expect(screen.queryByRole("button", { name: "更换封面" })).toBeNull();
  expect(screen.getByText(/订阅 4K 洗版/)).toBeTruthy();
  unmount();

  useProfiles.setState({
    activeId: "p-kids",
    items: [{ id: "p-kids", name: "儿童", kids: true, has_pin: false, color: "lime", icon: "film", created_at: 1 }],
    loaded: true,
    activeLocked: false,
    loadFailed: false,
  });
  useSession.setState({ me: { id: 2, username: "viewer", base_path: "/", role: 0, disabled: false, permission: 1, otp: false } });
  const client2 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client2}>
    <CinemaDetailSheet target={{ kind: "item", item: baseItem }} allItems={[baseItem]} onClose={vi.fn()} onOpenDir={vi.fn()} />
  </QueryClientProvider>);
  await screen.findByText("克里斯托弗·诺兰");
  expect(screen.queryByText(/订阅 4K 洗版/)).toBeNull();
  fireEvent.click(screen.getByLabelText("更多操作"));
  expect(await screen.findByRole("button", { name: "打开目录" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "整理" })).toBeNull();
  expect(screen.queryByRole("button", { name: "更换封面" })).toBeNull();
  useProfiles.setState({ activeId: "", items: [], loaded: true, activeLocked: false, loadFailed: false });
});

it("resolves Person and Studio missing-work 找资源 to the library root instead of nesting inside a double-wrapped or single-file movie", async () => {
  const { useUi } = await import("../stores/ui");
  const { resolveFranchiseFindBase, resolveStandaloneFindBase } = await import("../media/services/resourceQuery");
  expect(resolveStandaloneFindBase("/115/影视库/天气之子 (2019)/天气之子 (2019)", ["/115/影视库"], "/115/影视库")).toBe("/115/影视库");
  expect(resolveStandaloneFindBase("/115/影视库/星际穿越 (2014).mkv", ["/115/影视库"], "/115/影视库")).toBe("/115/影视库");
  expect(resolveFranchiseFindBase({
    itemPath: "/115/影视库/天气之子 (2019)/天气之子 (2019)",
    libraryPaths: ["/115/影视库"],
    finderFolder: "/115/影视库",
  })).toBe("/115/影视库");
  expect(resolveFranchiseFindBase({
    itemPath: "/115/影视库/漫威合集/复仇者联盟 (2012)",
    libraryPaths: ["/115/影视库"],
    finderFolder: "/115/影视库",
  })).toBe("/115/影视库/漫威合集");

  const dialog = vi.spyOn(useUi.getState(), "openDialog").mockImplementation(() => undefined);
  const nestedMovie: LibraryItem = {
    ...baseItem,
    title: "天气之子",
    path: "/115/影视库/天气之子 (2019)/天气之子 (2019)",
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}>
    <CinemaDetailSheet target={{ kind: "item", item: nestedMovie }} allItems={[nestedMovie]} onClose={vi.fn()} onOpenDir={vi.fn()} />
  </QueryClientProvider>);

  fireEvent.click(await screen.findByText("克里斯托弗·诺兰"));
  await screen.findByText("奥本海默");
  fireEvent.click(screen.getByRole("button", { name: "找资源" }));
  expect(dialog).toHaveBeenCalledWith({
    kind: "resources",
    query: "奥本海默",
    base: "/115/影视库",
    folder: undefined,
  });
  dialog.mockRestore();
});

it("opens Windows compatibility choices without fetching a second playback URL", async () => {
  const ua = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Windows NT 10.0");
  try {
    vi.mocked(libraryExtra.external).mockClear();
    render(<QueryClientProvider client={new QueryClient()}>
      <CinemaDetailSheet target={{ kind: "item", item: baseItem }} allItems={[baseItem]} onClose={() => undefined} onOpenDir={() => undefined} />
    </QueryClientProvider>);
    fireEvent.click(await screen.findByRole("button", { name: /外部播放/ }));
    await screen.findByText("复制直链地址");
    expect(screen.queryByText("PotPlayer")).toBeNull();
    fireEvent.click(screen.getByText("手动选择播放器"));
    expect(await screen.findByText("PotPlayer")).toBeDefined();
    expect(screen.getByText(/小幻影视.*接入媒体库/)).toBeDefined();
    expect(libraryExtra.external).toHaveBeenCalledTimes(1);
  } finally {
    ua.mockRestore();
  }
});
