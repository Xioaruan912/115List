import { basename, isInside, parent } from "../../lib/path";

export function buildEpisodeFindQuery(title: string, season: number | undefined, episode: number): string {
  const tag = `S${String(season ?? 1).padStart(2, "0")}E${String(episode).padStart(2, "0")}`;
  return `${title} ${tag}`;
}

function cleanDirPath(p: string | undefined): string {
  return (p ?? "").trim().replace(/(.)\/+$/, "$1");
}

function normalizeFolderTitleStem(name: string): string {
  return name
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/[（(](?:19|20)\d{2}[)）]/g, " ")
    .replace(/[\s._-]+/g, "")
    .toLowerCase();
}

/**
 * Resolves the target save directory when searching for an independent missing work
 * (e.g. from Person or Studio filmography). Always lands at the matching configured
 * media library root (or configured resource finder folder), never nested inside the
 * currently opened movie/series/season folder and never above a single-file library root.
 */
export function resolveStandaloneFindBase(
  referencePath: string,
  libraryPaths: readonly string[],
  finderFolder?: string,
): string {
  const ref = cleanDirPath(referencePath);
  let matchedRoot = "";
  for (const rawRoot of libraryPaths) {
    const root = cleanDirPath(rawRoot);
    if (!root || root === "/") continue;
    if (ref === root || (ref && isInside(ref, root))) {
      if (root.length > matchedRoot.length) matchedRoot = root;
    }
  }
  if (matchedRoot) return matchedRoot;
  const fallbackFinder = cleanDirPath(finderFolder);
  if (fallbackFinder) return fallbackFinder;
  const p = ref ? parent(ref) : "";
  return (p && p !== "/" ? p : "") || "/影视库";
}

/**
 * Resolves the target save directory for missing sequels/parts in the same franchise:
 * preserves an explicit collection container folder under the library root, while peeling
 * accidental duplicate movie-title wrapper folders and keeping single-file items inside their root.
 */
export function resolveFranchiseFindBase(args: {
  itemPath: string;
  isFile?: boolean;
  libraryPaths: readonly string[];
  finderFolder?: string;
}): string {
  const itemPath = cleanDirPath(args.itemPath);
  const standaloneRoot = resolveStandaloneFindBase(itemPath, args.libraryPaths, args.finderFolder);
  if (!itemPath) return standaloneRoot;
  if (args.isFile) {
    const dir = parent(itemPath);
    if (dir && (dir === standaloneRoot || isInside(dir, standaloneRoot))) return dir;
    return standaloneRoot;
  }
  const innerStem = normalizeFolderTitleStem(basename(itemPath));
  let cand = parent(itemPath);
  while (cand && cand !== "/" && cand !== standaloneRoot && innerStem && normalizeFolderTitleStem(basename(cand)) === innerStem) {
    cand = parent(cand);
  }
  if (cand && (cand === standaloneRoot || isInside(cand, standaloneRoot))) {
    return cand;
  }
  return standaloneRoot;
}
