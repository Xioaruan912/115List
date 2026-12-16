import type { LibraryItem } from "../../api/posters";

const CJK_RE = /\p{Script=Han}/u;
const CJK_BOUNDARY_RE = /^(?:[：:·\-（(]|\s+[-:]|第[一二三四五六七八九十百\d]+[季部篇]?|番外|前传|续篇|外传|特别篇|剧场版|\d+(?:$|[：:\s季部篇]))/;
const LATIN_BOUNDARY_RE = /^(?:[：:·（(]|\s+[-:]\s*|\s+(?:ii|iii|iv|v|z|gt|super|kai|\d+)\b)/i;

function normalizeSeriesTitle(raw: string | undefined): string {
  if (!raw) return "";
  return raw
    .trim()
    .replace(/\s*[（(]\s*(?:19|20)\d{2}\s*[)）]\s*$/u, "")
    .replace(/\s*(?:第[一二三四五六七八九十百\d]+季|Season\s*\d+|S\d{1,2})\s*$/iu, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function extractFranchiseRoot(normalized: string): string {
  if (!normalized) return "";
  return normalized.split(/[：:]|\s+-\s+|·/)[0].trim();
}

function isValidFranchiseRoot(root: string): boolean {
  if (!root) return false;
  return CJK_RE.test(root) ? root.length >= 2 : root.length >= 4;
}

function titlesShareFranchise(rawA: string | undefined, rawB: string | undefined): boolean {
  const a = normalizeSeriesTitle(rawA);
  const b = normalizeSeriesTitle(rawB);
  if (!a || !b) return false;

  const rootA = extractFranchiseRoot(a);
  const rootB = extractFranchiseRoot(b);
  if (isValidFranchiseRoot(rootA) && rootA === rootB) return true;

  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  if (!isValidFranchiseRoot(shorter) || !longer.startsWith(shorter)) return false;
  const rest = longer.slice(shorter.length);
  if (!rest) return true;
  return CJK_RE.test(shorter) ? CJK_BOUNDARY_RE.test(rest) : LATIN_BOUNDARY_RE.test(rest);
}

/** Returns true when two TV items belong to the same series or spin-off franchise. */
export function isRelatedSeriesFamily(
  base: Pick<LibraryItem, "id" | "kind" | "title" | "original" | "collection" | "path">,
  cand: Pick<LibraryItem, "id" | "kind" | "title" | "original" | "collection" | "path">,
  displayTitle?: string,
): boolean {
  if (cand.kind !== "tv") return false;
  if (cand.path && base.path && cand.path === base.path) return false;
  if (base.id > 0 && cand.id === base.id) return false;
  if (base.collection && base.collection > 0 && cand.collection === base.collection) return true;

  if (titlesShareFranchise(displayTitle || base.title, cand.title)) return true;
  if (displayTitle && displayTitle !== base.title && titlesShareFranchise(base.title, cand.title)) return true;
  if (base.original?.trim() && cand.original?.trim()) {
    return titlesShareFranchise(base.original, cand.original);
  }
  return false;
}

/** Finds same-franchise and spin-off TV series in the library, sorted chronologically. */
export function findRelatedSeries(
  base: LibraryItem,
  displayTitle: string,
  allItems: LibraryItem[],
  limit = 10,
): LibraryItem[] {
  return allItems
    .filter(cand => isRelatedSeriesFamily(base, cand, displayTitle))
    .sort((a, b) => (a.year || 9999) - (b.year || 9999) || a.title.localeCompare(b.title, "zh-Hans-CN"))
    .slice(0, limit);
}
