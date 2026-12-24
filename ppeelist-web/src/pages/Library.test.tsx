import { syncLibrary } from "../lib/librarySync";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { libraryExtra } from "../api/libraryExtra";
import { library, libraryNews, type LibraryItem } from "../api/posters";
import { consolidateLibrary, libraryDuplicates, watchlist } from "../api/watchlist";
import Library from "./Library";
import { useProfiles } from "../stores/profiles";
import { useSession } from "../stores/session";

vi.mock("../api/posters", async importOriginal => ({
  ...await importOriginal<typeof import("../api/posters")>(),
  library: vi.fn(), libraryNews: vi.fn().mockResolvedValue({ items: [], computing: false, at: "" }),
}));
vi.mock("../api/libraryExtra", () => ({
  libraryExtra: {
    lists: vi.fn().mockResolvedValue({ lists: [] }),
    mutateList: vi.fn(),
    shareList: vi.fn(),
    strmStatus: vi.fn().mockResolvedValue({ is_admin: true, default_dir: "/tmp/strm" }),
    strmExport: vi.fn(),
    strmZipDownload: vi.fn(),
    strmRotate: vi.fn(),
  },
}));
vi.mock("../api/watchlist", () => ({
  libraryDuplicates: vi.fn(), consolidateLibrary: vi.fn(), relocateLibraryItem: vi.fn(), watchlist: { list: vi.fn().mockResolvedValue({ items: [] }) },
}));
vi.mock("../api/adult", () => ({ adult: { status: async () => ({enabled:false}) }, isAdultPath: () => false }));
vi.mock("../hooks/useLibraryScope", () => ({ useLibraryScope: () => ({ paths: ["/media"], enabled: true, known: true }) }));
vi.mock("../hooks/useResourceRoot", () => ({ useResourceRoot: () => ({ folder: "/media", enabled: true }) }));
vi.mock("../components/Profiles", () => ({ ProfileChip: () => null }));
vi.mock("../components/CinemaDetailSheet", () => ({
  CinemaDetailSheet: ({ target }: { target: { kind: string; item?: { title: string } } | null }) =>
    target?.kind === "item" ? <div data-testid="cinema-detail">{target.item?.title}</div> : null,
}));
vi.mock("../components/Dialogs", () => ({ Dialogs: () => null }));
vi.mock("../components/SeriesPanel", () => ({ cnNumeral: String, Strip: "div" }));
vi.mock("../components/Sheet", () => ({ Sheet: ({open,children}: {open: boolean; children: React.ReactNode}) => open ? <section>{children}</section> : null }));
vi.mock("motion/react", () => ({
  motion: new Proxy({}, { get: (_target, tag) => tag }), useReducedMotion: () => true, useDragControls: () => ({ start: vi.fn() }), AnimatePresence: "div",
}));

const film = (id: number, extra: Partial<LibraryItem> = {}): LibraryItem => ({
  kind:"movie", id, title: "影片" + id, at: 10000-id, path: "/media/影片" + id, ...extra,
});
function start() {
  const client = new QueryClient({defaultOptions:{queries:{retry:false}}});
  return { client, mounted: render(<QueryClientProvider client={client}><Library /></QueryClientProvider>) };
}
beforeEach(() => {
  sessionStorage.clear(); localStorage.clear();
  useProfiles.setState({ activeId: "", items: [], loaded: true, activeLocked: false, loadFailed: false });
  useSession.setState({me:{id:1,username:"test",base_path:"/",role:2,disabled:false,permission:65535,otp:false}});
  vi.mocked(library).mockReset().mockResolvedValue({items:[film(1)], blur:false});
  vi.mocked(libraryNews).mockReset().mockResolvedValue({items:[], computing:false, at:""});
  vi.mocked(libraryExtra.lists).mockReset().mockResolvedValue({lists:[]});
  vi.mocked(libraryDuplicates).mockReset().mockResolvedValue({groups:[]});
  vi.mocked(consolidateLibrary).mockReset().mockResolvedValue({actions:[], apply:false});
  vi.mocked(watchlist.list).mockReset().mockResolvedValue({items:[]});
});
afterEach(cleanup);

it.each(["山海", "山海系列"])("counts collection-only search hits for %s", async query => {
  vi.mocked(library).mockResolvedValue({items:[film(1,{collection:3,collection_name:"山海系列"}),film(2,{collection:3,collection_name:"山海系列"})],blur:false});
  start();
  fireEvent.change(screen.getByRole("textbox",{name:"搜索片库"}),{target:{value:query}});
  await screen.findByText("山海",{exact:true});
  expect(screen.queryByText(`片库里没有「${query}」`)).toBeNull();
  expect(screen.getByText("2 / 2 部")).toBeTruthy();
  expect((screen.getByRole("button",{name:"随便看一部"}) as HTMLButtonElement).disabled).toBe(false);
});
it("never calls an incomplete audit clean, and retries a failed source", async () => {
  vi.mocked(consolidateLibrary).mockRejectedValueOnce(new Error("network offline"));
  start(); fireEvent.click(screen.getByRole("button",{name:"片库体检"}));
  await screen.findByText(/目录规整.*失败/);
  expect(screen.queryByText("片库结构整洁")).toBeNull();
  fireEvent.click(screen.getByRole("button",{name:"重试目录规整"}));
  await screen.findByText("片库结构整洁");
});
it("does not certify cached empty data after an audit refresh fails", async () => {
  const { client } = start(); fireEvent.click(screen.getByRole("button",{name:"片库体检"}));
  await screen.findByText("片库结构整洁");
  vi.mocked(libraryDuplicates).mockRejectedValueOnce(new Error("offline"));
  await act(() => client.invalidateQueries({queryKey:["library-duplicates"]}));
  await screen.findByText(/重复与缺集.*刷新失败/);
  expect(screen.queryByText("片库结构整洁")).toBeNull();
});
it("bounds the mounted poster count for 601 titles and restores scroll", async () => {
  localStorage.setItem("ppeelist:library-group","0");
  vi.mocked(library).mockResolvedValue({items:Array.from({length:601},(_,i)=>film(i+1)),blur:false});
  const {mounted} = start();
  await screen.findByText("601 部");
  expect(screen.queryByText("影片601")).toBeNull();
  expect(screen.queryByRole("button",{name:/显示更多/})).toBeNull();
  expect(document.querySelectorAll("[data-card]").length).toBeLessThan(96);
  const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
  Object.defineProperty(window, "scrollY", { configurable: true, value: 18500 });
  fireEvent.scroll(window);
  mounted.unmount(); start();
  await screen.findByText("601 部");
  expect(scrollTo).toHaveBeenCalledWith(0, 18500);
  scrollTo.mockRestore();
  Object.defineProperty(window, "scrollY", { configurable: true, value: 0 });
}, 25000);
it("offers an actual folder as a starting point for an empty library", async () => {
  vi.mocked(library).mockResolvedValue({items:[],blur:false});
  start();
  await waitFor(()=>expect(screen.getByRole("button",{name:/打开片库目录/})).toBeTruthy());
});

it("keeps partial findings visible, blocks a bulk action on an incomplete preview", async () => {
  vi.mocked(consolidateLibrary).mockResolvedValueOnce({actions:[{kind:"merge",path:"/a",target:"/b",name:"目录 A"}],apply:false,incomplete:true});
  start(); fireEvent.click(screen.getByRole("button",{name:"片库体检"}));
  await screen.findByText("目录 A");
  expect(screen.getByText(/部分目录未能检查/)).toBeTruthy();
  expect((screen.getByRole("button",{name:"一键合并规整"}) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.queryByText("片库结构整洁")).toBeNull();
});
it("does not request global consolidation for a scoped user, or call it a full clean audit", async () => {
  useSession.setState({me:{id:7,username:"member",base_path:"/media",role:0,disabled:false,permission:65535,otp:false}});
  start(); fireEvent.click(screen.getByRole("button",{name:"片库体检"}));
  await screen.findByText("当前检查范围未发现重复、错放或缺集");
  expect(consolidateLibrary).not.toHaveBeenCalled();
  expect(screen.queryByText("片库结构整洁")).toBeNull();
});
it("requires a separate confirmation for a bulk directory operation", async () => {
  vi.mocked(consolidateLibrary).mockResolvedValue({actions:[{kind:"merge",path:"/a",target:"/b",name:"目录 A"}],apply:false});
  start(); fireEvent.click(screen.getByRole("button",{name:"片库体检"}));
  fireEvent.click(await screen.findByRole("button",{name:"一键合并规整"}));
  expect(consolidateLibrary).not.toHaveBeenCalledWith(true);
  fireEvent.click(screen.getByRole("button",{name:"取消"}));
  expect(consolidateLibrary).not.toHaveBeenCalledWith(true);
  expect(screen.queryByRole("button",{name:"确认执行规整"})).toBeNull();
});
it("a hit on a single title keeps its whole collection card, but counts only that title", async () => {
  vi.mocked(library).mockResolvedValue({items:[film(1,{collection:3,collection_name:"山海系列"}),film(2,{collection:3,collection_name:"山海系列"})],blur:false});
  start();
  fireEvent.change(screen.getByRole("textbox",{name:"搜索片库"}),{target:{value:"影片2"}});
  await screen.findByText("山海",{exact:true});
  expect(screen.getByText("1 / 2 部")).toBeTruthy();
});

it("filters library items by TMDB thematic genres and combines with media category", async () => {
  vi.mocked(library).mockResolvedValue({
    items: [
      film(1, { title: "异形", cat: "movie", genres: ["科幻", "恐怖"] }),
      film(2, { title: "遗传厄运", cat: "movie", genres: ["恐怖", "惊悚"] }),
      film(3, { title: "怪奇物语", kind: "tv", cat: "tv", genres: ["科幻", "悬疑"] }),
    ],
    blur: false,
  });
  start();
  await screen.findByText("异形");
  const genreGroup = screen.getByRole("group", { name: "题材分类" });
  expect(genreGroup).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: /恐怖/ }));
  await screen.findByText("2 / 3 部");
  expect(screen.getByText("异形")).toBeTruthy();
  expect(screen.getByText("遗传厄运")).toBeTruthy();
  expect(screen.queryByText("怪奇物语")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: /科幻/ }));
  await screen.findByText("2 / 3 部");
  expect(screen.getByText("异形")).toBeTruthy();
  expect(screen.getByText("怪奇物语")).toBeTruthy();
  expect(screen.queryByText("遗传厄运")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: /电影/ }));
  await screen.findByText("1 / 3 部");
  expect(screen.getByText("异形")).toBeTruthy();
  expect(screen.queryByText("怪奇物语")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "重置筛选" }));
  await screen.findByText("3 部");
  expect(screen.getByText("怪奇物语")).toBeTruthy();
});

it("keeps 刚入库 and 追剧与新片 collapsed by default, toggles on demand, and hides while filtering", async () => {
  vi.mocked(library).mockResolvedValue({
    items: [film(1, { title: "星际穿越", cat: "movie", genres: ["科幻"] })],
    blur: false,
  });
  vi.mocked(libraryNews).mockResolvedValue({
    items: [{ kind: "season", id: 99, title: "暗黑", season: 2, date: "2026-12-01", query: "暗黑", dir: "/media/暗黑" }],
    computing: false,
    at: "",
  });
  start();
  const recentToggle = await screen.findByRole("button", { name: /刚入库/ });
  const newsToggle = await screen.findByRole("button", { name: /追剧与新片/ });
  expect(recentToggle.getAttribute("aria-expanded")).toBe("false");
  expect(newsToggle.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByRole("region", { name: "刚入库" })).toBeNull();
  expect(screen.queryByRole("region", { name: "追剧与新片" })).toBeNull();

  fireEvent.click(recentToggle);
  expect(screen.getByRole("region", { name: "刚入库" })).toBeTruthy();
  expect(recentToggle.getAttribute("aria-expanded")).toBe("true");

  fireEvent.click(newsToggle);
  expect(screen.getByRole("region", { name: "追剧与新片" })).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: /科幻/ }));
  expect(screen.queryByRole("region", { name: "刚入库" })).toBeNull();
  expect(screen.queryByRole("region", { name: "追剧与新片" })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "重置筛选" }));
  const recentRegion = await screen.findByRole("region", { name: "刚入库" });
  expect(recentRegion).toBeTruthy();
  const collapseButtons = screen.getAllByRole("button", { name: "收起" });
  fireEvent.click(collapseButtons[0]);
  expect(screen.queryByRole("region", { name: "刚入库" })).toBeNull();
});

it("filters by region, decade, and 4K spec in 更多筛选 and filters by custom list", async () => {
  vi.mocked(library).mockResolvedValue({
    items: [
      film(1, { title: "流浪地球2", year: 2023, region: "华语", uhd: true, cat: "movie", genres: ["科幻"], studios: ["光线影业"] }),
      film(2, { title: "寄生虫", year: 2019, region: "日韩", uhd: false, cat: "movie", genres: ["剧情"], studios: ["CJ 娱乐"] }),
      film(3, { title: "瞬息全宇宙", year: 2022, region: "欧美", iso: true, cat: "movie", genres: ["科幻"], studios: ["A24"] }),
    ],
    blur: false,
  });
  vi.mocked(libraryExtra.lists).mockResolvedValue({
    lists: [{ id: "l1", name: "周末科幻", items: ["movie/1"], created_at: 1, updated_at: 1 }],
  });
  start();
  await screen.findByText("流浪地球2");

  fireEvent.click(screen.getByRole("button", { name: /更多筛选/ }));
  fireEvent.click(screen.getByRole("button", { name: "华语" }));
  await screen.findByText("1 / 3 部");
  expect(screen.getByText("流浪地球2")).toBeTruthy();
  expect(screen.queryByText("寄生虫")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "重置筛选" }));
  await screen.findByText("3 部");

  fireEvent.click(screen.getByRole("button", { name: "4K" }));
  await screen.findByText("1 / 3 部");
  expect(screen.getByText("流浪地球2")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "重置筛选" }));
  fireEvent.click(screen.getByRole("button", { name: /A24/ }));
  await screen.findByText("1 / 3 部");
  expect(screen.getByText("瞬息全宇宙")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "重置筛选" }));
  fireEvent.change(screen.getByRole("textbox", { name: "搜索片库" }), { target: { value: "A24" } });
  await screen.findByText("1 / 3 部");
  expect(screen.getByText("瞬息全宇宙")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "重置筛选" }));
  fireEvent.click(await screen.findByRole("button", { name: /周末科幻/ }));
  await screen.findByText("1 / 3 部");
  expect(screen.getByText("流浪地球2")).toBeTruthy();
  expect(screen.getByRole("button", { name: /分享片单/ })).toBeTruthy();
}, 15000);

it("opens CinemaDetailSheet directly for owned single-file watchlist movies and hides radar controls in sub-profiles", async () => {
  const parasite = film(496243, { title: "寄生虫", year: 2019, file: true, path: "/media/寄生虫 (2019).mp4" });
  vi.mocked(library).mockResolvedValue({ items: [parasite], blur: false });
  vi.mocked(watchlist.list).mockResolvedValue({
    items: [
      { key: "movie/496243", kind: "movie", id: 496243, title: "寄生虫", year: 2019, added_at: 1, in_library: true, library_path: "/media/寄生虫 (2019).mp4" },
      { key: "movie/693134", kind: "movie", id: 693134, title: "沙丘2", year: 2024, added_at: 2, in_library: false, auto_grab: true, target_spec: "4k" },
    ],
  });
  const { mounted } = start();
  const openDetailBtn = await screen.findByRole("button", { name: "查看详情" });
  expect(screen.getByRole("button", { name: /立即巡检/ })).toBeTruthy();
  fireEvent.click(openDetailBtn);
  expect((await screen.findByTestId("cinema-detail")).textContent).toBe("寄生虫");
  mounted.unmount();

  useProfiles.setState({
    activeId: "p2",
    items: [{ id: "p2", name: "伴侣", kids: false, has_pin: false, color: "lime", icon: "film", created_at: 1 }],
    loaded: true,
    activeLocked: false,
    loadFailed: false,
  });
  start();
  await screen.findByRole("button", { name: "查看详情" });
  expect(screen.queryByRole("button", { name: /立即巡检/ })).toBeNull();
});

it("updates an active search after import without resetting the filter", async () => {
  const { client } = start();
  await screen.findByText("1 部");
  const input = screen.getByRole("textbox", { name: "搜索片库" });
  fireEvent.change(input, { target: { value: "影片2" } });
  await screen.findByText("0 / 1 部");
  vi.mocked(library).mockResolvedValue({ items: [film(1), film(2)], blur: false });
  await act(async () => { await syncLibrary(client); });
  await screen.findByText("1 / 2 部");
  expect((input as HTMLInputElement).value).toBe("影片2");
  fireEvent.keyDown(input, { key: "Escape" });
  await screen.findByText("2 部");
});
