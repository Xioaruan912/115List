import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rememberedSubtitleTrack, rememberSubtitleTrack } from "../lib/subtitles";
import { Role } from "../lib/types";
import { useSession } from "../stores/session";
import { SubtitleSearch } from "./SubtitleSearch";

const mocks = vi.hoisted(() => ({
  status: vi.fn(),
  search: vi.fn(),
  files: vi.fn(),
  save: vi.fn(),
  saveBatch: vi.fn(),
  autoSeason: vi.fn(),
  listDir: vi.fn(),
  reload: vi.fn(),
}));

vi.mock("../api/subtitles", async importOriginal => {
  const actual = await importOriginal<typeof import("../api/subtitles")>();
  return {
    ...actual,
    onlineSubtitles: {
      status: mocks.status,
      search: mocks.search,
      files: mocks.files,
      save: mocks.save,
      saveBatch: mocks.saveBatch,
      autoSeason: mocks.autoSeason,
    },
  };
});

vi.mock("../api/fs", () => ({
  listDir: mocks.listDir,
}));

vi.mock("../lib/actions", () => ({
  reload: mocks.reload,
}));

function renderWithQuery(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

describe("SubtitleSearch", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });
    mocks.status.mockResolvedValue({ enabled: true });
    mocks.search.mockResolvedValue({
      items: [{ id: 101, name: "海边的曼彻斯特 中英双语", lang: "双语", type: "ASS", score: 9 }],
    });
    mocks.files.mockResolvedValue({
      items: [{ name: "Manchester.chs&eng.ass", size: "120 KB" }],
    });
    mocks.save.mockResolvedValue({ name: "海边的曼彻斯特 (2016).zh.ass" });
    mocks.listDir.mockResolvedValue({ content: [], total: 0, write: true, provider: "115 Cloud" });
    mocks.reload.mockResolvedValue(undefined);
    useSession.setState({
      me: { id: 2, username: "admin", role: Role.Admin, base_path: "/", permission: 1023, disabled: false, otp: false },
      status: "ready",
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("retries only missing episodes from a partially saved season", async()=>{
    const pairs=[1,2,3].map(ep=>({video:"Show.S01E0"+ep+".mkv",file:"Show.S01E0"+ep+".srt"}));
    mocks.listDir.mockResolvedValue({content:pairs.map(p=>({name:p.video,size:1000,is_dir:false,type:2})),write:true,provider:"115 Cloud"});
    mocks.autoSeason.mockResolvedValue({pairs,pack_id:12,lang:"chs",saved:[{video:pairs[0].video,name:"ok.srt"}],skipped:1,errors:[pairs[1].video+": missing"]});
    mocks.saveBatch.mockResolvedValue({saved:[{video:pairs[1].video,name:"second.srt"}],skipped:0});
    renderWithQuery(<SubtitleSearch path="/demo/season" isDir onClose={()=>{}}/>);
    fireEvent.click(await screen.findByText("整季 · 3 集"));
    fireEvent.click(await screen.findByText("自动匹配并保存整季"));
    fireEvent.click(await screen.findByText("仅重试失败集"));
    await waitFor(()=>expect(mocks.saveBatch).toHaveBeenCalledWith("/demo/season","",12,"chs",[pairs[1]],false));
    await waitFor(()=>expect(screen.queryByText("仅重试失败集")).toBeNull());
    expect(screen.getByText("已跳过")).toBeTruthy();
  });

  it("downloads subtitle directly into the video's same directory", async () => {
    const onClose = vi.fn();
    renderWithQuery(
      <SubtitleSearch path="/115/影视库/海边的曼彻斯特 (2016)/海边的曼彻斯特 (2016).mkv" onClose={onClose} />,
    );

    expect(await screen.findByText("海边的曼彻斯特 (2016).mkv")).toBeTruthy();
    fireEvent.click(await screen.findByText("海边的曼彻斯特 中英双语"));
    const downloadBtn = await screen.findByRole("button", { name: "保存" });
    fireEvent.click(downloadBtn);

    await waitFor(() => {
      expect(mocks.save).toHaveBeenCalledWith(
        "/115/影视库/海边的曼彻斯特 (2016)/海边的曼彻斯特 (2016).mkv",
        "",
        101,
        "Manchester.chs&eng.ass",
        "双语",
        false,
      );
    });
    expect(mocks.reload).toHaveBeenCalledWith("/115/影视库/海边的曼彻斯特 (2016)", true);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("resolves videos inside a movie/TV folder and lets the user switch episodes", async () => {
    mocks.listDir.mockResolvedValue({
      content: [
        { name: "Show.S01E01.mkv", size: 1000, is_dir: false, modified: "", type: 2 },
        { name: "Show.S01E02.mkv", size: 1100, is_dir: false, modified: "", type: 2 },
        { name: "Show.S01E01.zh.srt", size: 50, is_dir: false, modified: "", type: 0 },
      ],
      total: 3,
      write: true,
      provider: "115 Cloud",
    });

    const onClose = vi.fn();
    renderWithQuery(
      <SubtitleSearch path="/115/影视库/某剧 第一季" isDir title="某剧 第一季" onClose={onClose} />,
    );

    expect(await screen.findByLabelText("选择视频")).toBeTruthy();
    await waitFor(() => {
      expect(mocks.search).toHaveBeenCalledWith("/115/影视库/某剧 第一季/Show.S01E01.mkv", "", "");
    });

    fireEvent.click(screen.getByLabelText("选择视频"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Show.S01E02.mkv" }));
    await waitFor(() => {
      expect(mocks.search).toHaveBeenCalledWith("/115/影视库/某剧 第一季/Show.S01E02.mkv", "", "");
    });

    fireEvent.click(await screen.findByText("海边的曼彻斯特 中英双语"));
    fireEvent.click(await screen.findByRole("button", { name: "保存" }));

    await waitFor(() => {
      expect(mocks.save).toHaveBeenCalledWith(
        "/115/影视库/某剧 第一季/Show.S01E02.mkv",
        "",
        101,
        "Manchester.chs&eng.ass",
        "双语",
        false,
      );
    });
    // Multi-episode folder stays open and marks the downloaded item as 已下载.
    expect(await screen.findByText("已下载")).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText("选择视频"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Show.S01E01.mkv" }));
    fireEvent.click(await screen.findByText("海边的曼彻斯特 中英双语"));
    expect(await screen.findByRole("button", { name: "保存" })).toBeTruthy();
    expect(screen.queryByText("已下载")).toBeNull();
  });

  it("pins matching episode files to the top with a badge when opened for a single episode", async () => {
    mocks.listDir.mockResolvedValue({
      content: [
        { name: "嗜血法医 - S01E01 - 德克斯特.mkv", size: 1000, is_dir: false, modified: "", type: 2 },
        { name: "嗜血法医 - S01E02 - 鳄鱼.mkv", size: 1100, is_dir: false, modified: "", type: 2 },
      ],
      total: 2,
      write: true,
      provider: "115 Cloud",
    });
    mocks.files.mockResolvedValue({
      items: [
        { name: "Dexter.S01E01.1080p.BluRay.x265-RARBG.ass", size: "110 KB" },
        { name: "Dexter.S01E02.1080p.BluRay.x265-RARBG.ass", size: "115 KB" },
      ],
    });

    renderWithQuery(
      <SubtitleSearch path="/115/影视库/嗜血法医 (2006)/嗜血法医 第一季 (2006)/嗜血法医 - S01E02 - 鳄鱼.mkv" onClose={vi.fn()} />,
    );

    expect(await screen.findByText("整季 · 2 集")).toBeTruthy();
    fireEvent.click(await screen.findByText("海边的曼彻斯特 中英双语"));

    await screen.findByText("查看全部 2 个文件");
    const s02 = screen.getByText("Dexter.S01E02.1080p.BluRay.x265-RARBG.ass");
    expect(screen.queryByText(/Dexter.S01E01/)).toBeNull();
    fireEvent.click(screen.getByText("查看全部 2 个文件"));
    expect(screen.getByText("本集")).toBeTruthy();
    const s01 = screen.getByText("Dexter.S01E01.1080p.BluRay.x265-RARBG.ass");
    expect(Boolean(s02.compareDocumentPosition(s01) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    fireEvent.click(screen.getByText("整季 · 2 集"));
    expect(screen.queryByText("保存")).toBeNull();
    mocks.autoSeason.mockResolvedValue({ saved: [], skipped: 2, errors: [] });
    fireEvent.click(screen.getByText("自动匹配并保存整季"));
    await waitFor(() => expect(mocks.autoSeason).toHaveBeenCalledWith("/115/影视库/嗜血法医 (2006)/嗜血法医 第一季 (2006)", "", "", false));
    await screen.findByText("自动匹配并保存整季");
    fireEvent.click(await screen.findByText("海边的曼彻斯特 中英双语"));
    mocks.saveBatch.mockResolvedValue({ saved: [], skipped: 2 });
    fireEvent.click(await screen.findByText("保存匹配的 2 / 2 集"));
    await waitFor(() => expect(mocks.saveBatch).toHaveBeenCalledTimes(1));
    expect(mocks.saveBatch.mock.calls[0][4]).toHaveLength(2);
    expect(mocks.saveBatch.mock.calls[0][5]).toBe(false);
  });

  it("only resets stale track preferences after confirming replaced episodes in the directory", async () => {
    const videos = ["S01E01", "S01E02", "S01E03", "S01E04"];
    const content = videos.map(v => ({ name: v + ".mkv", size: 1000, is_dir: false, modified: "", type: 2 }));
    mocks.listDir.mockResolvedValue({ content: [...content, { name: "S01E01.chs.ass", is_dir: false }], write: true });
    const saved = videos.slice(0,3).map(v => ({video: v + ".mkv", name: v + ".chs.assrt-r1790000000000000001-123.srt"}));
    mocks.autoSeason.mockResolvedValue({ saved, errors: ["fourth episode upload failed"], skipped: 0 });
    mocks.reload.mockImplementationOnce((_dir, _hard, _announce, observer) => observer.onRead({ content: [
      ...content, ...saved.map(({name}, index) => ({ name, is_dir: false, size: index === 1 ? 10 : 123 })),
    ] }));
    for (const v of ["S01E01", "S01E02", "S01E04"]) rememberSubtitleTrack("/tv/" + v + ".mkv", v + ".chs.ass");
    renderWithQuery(<SubtitleSearch path="/tv" isDir onClose={vi.fn()} />);
    fireEvent.click(await screen.findByText("整季 · 4 集"));
    fireEvent.click(screen.getByLabelText("整季优先用新版，保留原字幕"));
    fireEvent.click(screen.getByText("自动匹配并保存整季"));
    await waitFor(() => expect(rememberedSubtitleTrack("/tv/S01E01.mkv")).toBeNull());
    expect(rememberedSubtitleTrack("/tv/S01E02.mkv")).toBe("S01E02.chs.ass");
    expect(rememberedSubtitleTrack("/tv/S01E03.mkv")).toBeNull();
    expect(rememberedSubtitleTrack("/tv/S01E04.mkv")).toBe("S01E04.chs.ass");
    for (const v of videos) rememberSubtitleTrack("/tv/" + v + ".mkv", null);
  });

  it("does not search without a configured provider", async () => {
    mocks.status.mockResolvedValue({ enabled: false });
    renderWithQuery(<SubtitleSearch path="/电影.mkv" onClose={vi.fn()} />);
    expect(await screen.findByText(/配置射手网字幕令牌/)).toBeTruthy();
    expect(mocks.search).not.toHaveBeenCalled();
  });

  it("keeps saves disabled for a read-only viewer", async () => {
    useSession.setState({ me: { ...useSession.getState().me!, role: Role.General, permission: 0 } });
    mocks.listDir.mockResolvedValue({ content: [], total: 0, write: false });
    renderWithQuery(<SubtitleSearch path="/电影.mkv" onClose={vi.fn()} />);
    fireEvent.click(await screen.findByText("海边的曼彻斯特 中英双语"));
    expect(await screen.findByText(/此目录只读/)).toBeTruthy();
    expect((await screen.findByRole("button", { name: "保存" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows empty search results and lets the user refine the query", async () => {
    mocks.search.mockResolvedValueOnce({ items: [] });
    renderWithQuery(<SubtitleSearch path="/电影.mkv" onClose={vi.fn()} />);
    expect(await screen.findByText(/没有找到/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("字幕关键词"), { target: { value: "曼彻斯特" } });
    fireEvent.click(screen.getByText("搜索"));
    expect(await screen.findByText("海边的曼彻斯特 中英双语")).toBeTruthy();
  });
});
