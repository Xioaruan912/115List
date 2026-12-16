// @vitest-environment node
import { readFileSync, readdirSync } from "node:fs";
import { join, posix } from "node:path";
import { parseSync } from "vite";
import { expect, it } from "vitest";

// Only the composition roots may import a workspace from outside its own directory.
const router = "player/shared/DeviceWorkspaceRouter";
const detail = "media/MediaDetail";
const sheet = "components/CinemaDetailSheet";
const shorts = "player/spaces/private-short/PrivateShortsPlayer";
const long = "player/spaces/private-long/PrivateLongVideoPlayer";
const ordinary = "player/spaces/ordinary/OrdinaryVideoPlayer";
const roots: Record<string, string[]> = {
  "components/VideoPlayer": [ordinary, long],
  "components/ShortsFeed": [shorts],
  "components/ShortsSection": [shorts],
  [router]: ["pc/Pc", "ipad/Ipad", "phone/Phone"].map(x => "player/devices/" + x + "PlayerWorkspace"),
  [sheet]: [detail, "media/collection/CollectionDetail"],
  [detail]: ["Movie", "Series", "Anime", "Documentary", "Variety"].map(x => "media/" + x.toLowerCase() + "/" + x + "Detail"),
};
const phonePrivate = new Set([
  shorts, "components/AdultSheets", "components/PrivateCinema", "components/ShortsSection", "pages/AdultLibrary",
]);

function allowed(from: string, to: string) {
  if (roots[from]?.includes(to)) return true;
  if (from.startsWith("player/devices/pc/") && /^player\/shared\/(TouchStage|useTouchBrightness)$/.test(to)) return false;
  if (to.startsWith("player/devices/phone/private/") && phonePrivate.has(from))
    return /\/(Session|policy)$/.test(to) || (from === shorts && to.endsWith("/useShortZoom"));
  if (from.startsWith("media/") && to.startsWith("player/")) return false;
  if (from.startsWith("player/") && to.startsWith("media/"))
    return from.startsWith("player/spaces/ordinary/") && to.startsWith("media/services/");
  const area = (to + "/").match(/^(player\/(?:devices|spaces)\/[^/]+|media\/(?:movie|series|anime|variety|documentary|collection))\//);
  return !area || from.startsWith(area[0]);
}

function dependencies(file: string, src: string) {
  const { module: mod, errors } = parseSync(file, src);
  if (errors.length) throw new Error(file + ": " + errors[0].message);
  const refs = [
    ...mod.staticImports.map(i => i.moduleRequest.value),
    ...mod.staticExports.flatMap(e => e.entries.map(i => i.moduleRequest?.value)),
    ...mod.dynamicImports.map(({ moduleRequest: r }) => src.slice(r.start, r.end).match(/^["'`]([^"'`]+)["'`]$/)?.[1]),
  ];
  return refs.flatMap(ref => {
    if (!ref || !(ref.startsWith(".") || ref.startsWith("/src/"))) return [];
    const path = ref.startsWith("/src/") ? ref.slice(5) : posix.join(posix.dirname(file), ref);
    return [posix.normalize(path).replace(/[?#].*$/, "").replace(/\.[cm]?[jt]sx?$/, "").replace(/\/index$/, "")];
  });
}

it("keeps device, space and media imports inside their workspaces", () => {
  const violations: string[] = [];
  const graph = new Map<string, string[]>();
  for (const raw of readdirSync("src", { recursive: true, encoding: "utf8" })) {
    const file = raw.replaceAll("\\", "/");
    if (!/\.[cm]?[jt]sx?$/.test(file) || /\.(test|spec|d)\.|(^|\/)__tests__\//.test(file)) continue;
    const from = file.replace(/\.[cm]?[jt]sx?$/, "");
    const deps = dependencies(file, readFileSync(join("src", file), "utf8"));
    graph.set(from, deps);
    for (const to of deps) if (!allowed(from, to)) violations.push(file + " -> " + to);
  }
  expect(violations).toEqual([]);
  for (const [from, targets] of Object.entries({ ...roots, [ordinary]: [router], [long]: [router] })) {
    for (const to of targets) {
      expect(graph.has(to), to).toBe(true);
      expect(graph.get(from), from).toContain(to);
    }
  }
});

it("rejects cross-workspace imports, re-exports and lazy imports", () => {
  const file = "player/devices/pc/Fixture.tsx";
  const deps = dependencies(file, `// 测试跨区
    import type { X } from "../ipad/X";
    export * from "../../shared/TouchStage";
    const lazy = import("../phone/Y");`);
  expect(deps).toHaveLength(3);
  for (const to of deps) expect(allowed(file, to), to).toBe(false);
  expect(allowed(ordinary, shorts)).toBe(false);
  expect(allowed(shorts, "media/services/danmakuQuery")).toBe(false);
  expect(allowed("media/movie/A", "media/series/B")).toBe(false);
  expect(allowed("media/shared/A", "media/variety/B")).toBe(false);
  expect(allowed("media/anime/A", "media/shared/EpisodePicker")).toBe(true);
});
