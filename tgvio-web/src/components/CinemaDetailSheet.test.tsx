import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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
      { kind: "company", id: 41077, name: "A24", logo: "/tgvio/poster/w185/a24.png", curated: true },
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
    missing: [{ kind: "movie", id: 493922, title: "遗传厄运", year: 2018, poster: "/tgvio/poster/w342/hereditary.jpg" }],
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
