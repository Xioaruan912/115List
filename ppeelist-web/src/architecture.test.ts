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
  if (from.startsWith("media/shared/") && (to === "media/core/capabilities" || to === "media/MediaDetail")) return false;
  if (from.startsWith("media/") && /^(pages\/AdultLibrary|components\/(PrivateCinema|AdultSheets))$/.test(to)) return false;
  if (from.startsWith("media/") && to.startsWith("player/")) return false;
  if (from.startsWith("player/") && to.startsWith("media/"))
    return from.startsWith("player/spaces/ordinary/") && to.startsWith("media/services/");
  const area = (to + "/").match(/^(player\/(?:devices|spaces)\/[^/]+|media\/(?:movie|series|anime|variety|documentary|collection))\//);
  return !area || from.startsWith(area[0]);
}

function resolveRef(file: string, ref?: string) {
  if (!ref || !(ref.startsWith(".") || ref.startsWith("/src/"))) return undefined;
  const path = ref.startsWith("/src/") ? ref.slice(5) : posix.join(posix.dirname(file), ref);
  return posix.normalize(path).replace(/[?#].*$/, "").replace(/\.[cm]?[jt]sx?$/, "").replace(/\/index$/, "");
}

function inspectFile(file: string, src: string) {
  const { module: mod, errors } = parseSync(file, src);
  if (errors.length) throw new Error(file + ": " + errors[0].message);
  const from = file.replace(/\.[cm]?[jt]sx?$/, "");
  const deps: string[] = [];
  const violations: string[] = [];

  for (const r of [
    ...mod.staticImports.map(i => i.moduleRequest.value),
    ...mod.staticExports.flatMap(e => e.entries.map(i => i.moduleRequest?.value)),
  ]) {
    const resolved = resolveRef(file, r);
    if (resolved) deps.push(resolved);
  }

  for (const { moduleRequest: r } of mod.dynamicImports) {
    const expr = src.slice(r.start, r.end).trim();
    const m = expr.match(/^(?:"([^"]+)"|'([^']+)'|`([^$`]+)`)$/);
    if (m) {
      const resolved = resolveRef(file, m[1] ?? m[2] ?? m[3]);
      if (resolved) deps.push(resolved);
    } else if (from.startsWith("player/") || from.startsWith("media/")) {
      violations.push(`${file} -> computed dynamic import(${expr})`);
    }
  }

  if (from.startsWith("player/devices/pc/")) {
    for (const imp of mod.staticImports) {
      const target = resolveRef(file, imp.moduleRequest.value);
      for (const entry of imp.entries) {
        if (entry.importName.kind === "Name" && /^(BrightnessHud|useTouchBrightness|TouchStage)$/.test(entry.importName.name ?? "")) {
          violations.push(`${file} imports forbidden PC brightness symbol ${entry.importName.name}`);
        }
        if (entry.importName.kind === "NamespaceObject" && target === "player/shared/Overlays") {
          violations.push(`${file} imports namespace from player/shared/Overlays (bypasses PC BrightnessHud ban)`);
        }
      }
    }
    const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    if (/\b(?:BrightnessHud|useTouchBrightness|TouchStage)\b/.test(codeOnly)) {
      violations.push(`${file} references forbidden PC brightness symbol in code`);
    }
    if (/\bbrightness\s*\(/i.test(codeOnly)) {
      violations.push(`${file} uses CSS brightness() filter in PC workspace`);
    }
  }

  return { deps, violations };
}

function dependencies(file: string, src: string) {
  return inspectFile(file, src).deps;
}

it("keeps device, space and media imports inside their workspaces", () => {
  const violations: string[] = [];
  const graph = new Map<string, string[]>();
  for (const raw of readdirSync("src", { recursive: true, encoding: "utf8" })) {
    const file = raw.replaceAll("\\", "/");
    if (!/\.[cm]?[jt]sx?$/.test(file) || /\.(test|spec|d)\.|(^|\/)__tests__\//.test(file)) continue;
    const from = file.replace(/\.[cm]?[jt]sx?$/, "");
    const { deps, violations: fileViolations } = inspectFile(file, readFileSync(join("src", file), "utf8"));
    graph.set(from, deps);
    violations.push(...fileViolations);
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
  expect(allowed("media/shared/A", "media/core/capabilities")).toBe(false);
  expect(allowed("media/shared/A", "media/MediaDetail")).toBe(false);
  expect(allowed("media/movie/MovieDetail", "components/PrivateCinema")).toBe(false);
  expect(allowed("media/anime/A", "media/shared/EpisodePicker")).toBe(true);
});

it("rejects computed dynamic imports and PC brightness symbols or filters", () => {
  const pcDyn = inspectFile("player/devices/pc/Fixture.tsx", `const x = "Ipad"; void import("../ipad/" + x);`);
  expect(pcDyn.violations.length).toBeGreaterThan(0);

  const mediaDyn = inspectFile("media/movie/Fixture.tsx", "const x = \"Series\"; void import(`../series/${x}`);");
  expect(mediaDyn.violations.length).toBeGreaterThan(0);

  const pcHud = inspectFile("player/devices/pc/Fixture.tsx", `import { BrightnessHud } from "../../shared/Overlays"; export const X = BrightnessHud;`);
  expect(pcHud.violations.length).toBeGreaterThan(0);

  const pcFilter = inspectFile("player/devices/pc/Fixture.tsx", `export function F() { return <video style={{ filter: "brightness(0.8)" }} />; }`);
  expect(pcFilter.violations.length).toBeGreaterThan(0);

  const pcCommentOnly = inspectFile("player/devices/pc/Fixture.tsx", `// Zero brightness filter or BrightnessHud\nexport function Ok() { return <video />; }`);
  expect(pcCommentOnly.violations).toEqual([]);
});
