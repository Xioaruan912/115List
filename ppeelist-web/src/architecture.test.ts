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
  if (to.startsWith("player/devices/phone/private/")) {
    if (from.startsWith("player/devices/phone/private/")) return true;
    if (from === "player/devices/phone/PhonePlayerWorkspace")
      return /\/(Session|LongControls|policy)$/.test(to);
    if (phonePrivate.has(from))
      return /\/(Session|policy)$/.test(to) || (from === shorts && to.endsWith("/useShortZoom"));
    return false;
  }
  if (to === router) return from === ordinary || from === long;
  if (to === detail || to === "media/collection/CollectionDetail") return from === sheet;
  if (to === "media/shared/EpisodePicker") return from.startsWith("media/");
  if (/^player\/shared\/(TouchStage|useTouchBrightness)$/.test(to))
    return /^(player\/devices\/(ipad|phone)\/|player\/shared\/(Menus|TouchStage)$)/.test(from);
  if (to === "player/shared/useKeyboardShortcuts")
    return /^player\/devices\/(pc|ipad)\//.test(from);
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

function splitTopSelectors(selectorList: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < selectorList.length; i++) {
    const ch = selectorList[i];
    if (ch === "(" || ch === "[") depth++;
    else if ((ch === ")" || ch === "]") && depth > 0) depth--;
    else if (ch === "," && depth === 0) {
      const part = selectorList.slice(start, i).trim();
      if (part) out.push(part);
      start = i + 1;
    }
  }
  const tail = selectorList.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}

function validateCssScope(file: string, css: string, allowedRootRe: RegExp, forbidBrightness = false): string[] {
  const violations: string[] = [];
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
  if (forbidBrightness && /\bbrightness\s*\(/i.test(stripped)) {
    violations.push(`${file} uses forbidden brightness() filter`);
  }

  const walk = (input: string) => {
    let i = 0;
    while (i < input.length) {
      while (i < input.length && /\s/.test(input[i])) i++;
      if (i >= input.length) break;
      const brace = input.indexOf("{", i);
      if (brace === -1) break;
      const prelude = input.slice(i, brace).trim();
      let depth = 1;
      let j = brace + 1;
      while (j < input.length && depth > 0) {
        if (input[j] === "{") depth++;
        else if (input[j] === "}") depth--;
        j++;
      }
      const body = input.slice(brace + 1, j - 1);
      i = j;
      if (!prelude) continue;
      if (/^@keyframes\b/i.test(prelude)) continue;
      if (/^@(media|container|supports|layer)\b/i.test(prelude)) {
        walk(body);
        continue;
      }
      if (prelude.startsWith("@")) continue;
      for (const sel of splitTopSelectors(prelude)) {
        if (!allowedRootRe.test(sel)) {
          violations.push(`${file} -> unscoped selector "${sel}"`);
        }
      }
    }
  };

  walk(stripped);
  return violations;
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
  expect(allowed("player/devices/phone/PhoneTransportBar", "player/devices/phone/private/Session")).toBe(false);
  expect(allowed("player/devices/phone/PhonePlayerWorkspace", "player/devices/phone/private/useShortZoom")).toBe(false);
  expect(allowed("pages/Library", "media/MediaDetail")).toBe(false);
  expect(allowed("components/CinemaDetailSheet", "media/shared/EpisodePicker")).toBe(false);
  expect(allowed("components/VideoPlayer", "player/shared/DeviceWorkspaceRouter")).toBe(false);
  expect(allowed("player/spaces/ordinary/OrdinaryVideoPlayer", "player/shared/TouchStage")).toBe(false);
  expect(allowed("player/devices/phone/PhonePlayerWorkspace", "player/shared/useKeyboardShortcuts")).toBe(false);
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

it("keeps domain stylesheets scoped to their workspace roots", () => {
  const playbackRe = /\.(video-player|transport-[a-z0-9-]+|player-head)\b/;
  const detailRe = /\.(cinema-detail|detail-[a-z0-9-]+|episode-[a-z0-9-]+|version-dot)\b/;
  const vaultRe = /\.vault-[a-z0-9-]+\b/;
  const libraryRe = /\.(cinema-[a-z0-9-]+|library-[a-z0-9-]+)\b/;

  expect(validateCssScope("src/styles/playback.css", readFileSync("src/styles/playback.css", "utf8"), playbackRe, true)).toEqual([]);
  expect(validateCssScope("src/styles/cinema-detail.css", readFileSync("src/styles/cinema-detail.css", "utf8"), detailRe)).toEqual([]);
  expect(validateCssScope("src/styles/vault.css", readFileSync("src/styles/vault.css", "utf8"), vaultRe)).toEqual([]);
  expect(validateCssScope("src/styles/library.css", readFileSync("src/styles/library.css", "utf8"), libraryRe)).toEqual([]);

  expect(validateCssScope("src/styles/playback.css", "video { filter: brightness(0.8); }", playbackRe, true).length).toBeGreaterThan(0);
  expect(validateCssScope("src/styles/vault.css", ".cinema-stage { padding: 0; }", vaultRe).length).toBeGreaterThan(0);
  expect(validateCssScope("src/styles/library.css", ".vault-main { display: none; }", libraryRe).length).toBeGreaterThan(0);
});
