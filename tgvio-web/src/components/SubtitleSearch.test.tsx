import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

  it("downloads subtitle directly into the video's same directory", async () => {
    const onClose = vi.fn();
    renderWithQuery(
      <SubtitleSearch path="/115/影视库/海边的曼彻斯特 (2016)/海边的曼彻斯特 (2016).mkv" onClose={onClose} />,
    );

    expect(await screen.findByText("同目录：海边的曼彻斯特 (2016)")).toBeTruthy();
    fireEvent.click(await screen.findByText("海边的曼彻斯特 中英双语"));
    const downloadBtn = await screen.findByRole("button", { name: "下载到同目录" });
    fireEvent.click(downloadBtn);

    await waitFor(() => {
      expect(mocks.save).toHaveBeenCalledWith(
        "/115/影视库/海边的曼彻斯特 (2016)/海边的曼彻斯特 (2016).mkv",
        "",
        101,
        "Manchester.chs&eng.ass",
        "双语",
        true,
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

    expect(await screen.findByText("已有 1 个字幕")).toBeTruthy();
    await waitFor(() => {
      expect(mocks.search).toHaveBeenCalledWith("/115/影视库/某剧 第一季/Show.S01E01.mkv", "", "");
    });

    fireEvent.click(screen.getByRole("button", { name: "Show.S01E02.mkv" }));
    await waitFor(() => {
      expect(mocks.search).toHaveBeenCalledWith("/115/影视库/某剧 第一季/Show.S01E02.mkv", "", "");
    });

    fireEvent.click(await screen.findByText("海边的曼彻斯特 中英双语"));
    fireEvent.click(await screen.findByRole("button", { name: "下载到同目录" }));

    await waitFor(() => {
      expect(mocks.save).toHaveBeenCalledWith(
        "/115/影视库/某剧 第一季/Show.S01E02.mkv",
        "",
        101,
        "Manchester.chs&eng.ass",
        "双语",
        true,
      );
    });
    // Multi-episode folder stays open and marks the downloaded item as 已下载.
    expect(await screen.findByText("已下载")).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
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

    expect(await screen.findByText("一键自动匹配整季字幕")).toBeTruthy();
    fireEvent.click(await screen.findByText("海边的曼彻斯特 中英双语"));

    expect(await screen.findByText("匹配当前集")).toBeTruthy();
    const s02 = screen.getByText("Dexter.S01E02.1080p.BluRay.x265-RARBG.ass");
    const s01 = screen.getByText("Dexter.S01E01.1080p.BluRay.x265-RARBG.ass");
    expect(Boolean(s02.compareDocumentPosition(s01) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
  });
});
