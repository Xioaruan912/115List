import { kindOf } from "../../lib/kind";
import { join } from "../../lib/path";
import { isExtraMediaName, parseDiscPartNumber } from "../../lib/playbackPolicy";
import { extractTags } from "../shared/versions";

export interface MovieDirEntry {
  name: string;
  is_dir: boolean;
  size: number;
  type?: number;
}

export interface MoviePartFile {
  part: number;
  label: string;
  name: string;
  path: string;
  size: number;
}

export interface MovieEdition {
  key: string;
  primaryFile: string;
  primaryPath: string;
  tags: string[];
  totalSize: number;
  isIso: boolean;
  parts: MoviePartFile[];
}

export interface MoviePartitionResult {
  editions: MovieEdition[];
  extras: MovieDirEntry[];
  orderedPrimaryFiles: string[];
  bdmvStreamDir?: string;
}

const DISC_PART_RE = /(?:^|[\s._\-\[(])(?:cd|disc|disk|part|pt)[ ._-]*([1-9])(?:$|[\s._\-\])])/i;
const HALF_PART_RE = /(?:[(（]([上下])[)）]|\s([上下]))(?=\.[a-z0-9]{2,4}$|$)/;

export const parseDiscPart = parseDiscPartNumber;
export const isExtraVideoName = isExtraMediaName;

function editionBaseKey(name: string): string {
  return name
    .replace(/\.[^.]+$/, "")
    .replace(DISC_PART_RE, " ")
    .replace(HALF_PART_RE, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function partitionMovieDirectory(dir: string, entries: readonly MovieDirEntry[]): MoviePartitionResult {
  const filmFiles = entries.filter(e => !e.is_dir && (kindOf(e as never) === "video" || /\.iso$/i.test(e.name)));
  const bdmvEntry = entries.find(e => e.is_dir && /^bdmv$/i.test(e.name.trim()));
  const bdmvStreamDir = bdmvEntry ? join(dir, bdmvEntry.name, "STREAM") : undefined;

  let mainFiles = filmFiles;
  let extras: MovieDirEntry[] = [];
  if (filmFiles.length > 1) {
    const nonExtra = filmFiles.filter(f => !isExtraVideoName(f.name));
    if (nonExtra.length > 0) {
      mainFiles = nonExtra;
      extras = filmFiles.filter(f => isExtraVideoName(f.name));
    }
  }

  const grouped = new Map<string, MovieDirEntry[]>();
  for (const f of mainFiles) {
    const part = parseDiscPart(f.name);
    const key = part > 0 ? `disc:${editionBaseKey(f.name)}` : `single:${f.name}`;
    const list = grouped.get(key) ?? [];
    list.push(f);
    grouped.set(key, list);
  }

  const editions: MovieEdition[] = [];
  for (const [key, list] of grouped.entries()) {
    const parts: MoviePartFile[] = list
      .map(f => {
        const part = parseDiscPart(f.name) || 1;
        return {
          part,
          label: `CD${part}`,
          name: f.name,
          path: join(dir, f.name),
          size: f.size,
        };
      })
      .sort((a, b) => a.part - b.part || a.name.localeCompare(b.name, "zh-CN", { numeric: true }));
    const primary = parts[0];
    const totalSize = parts.reduce((sum, p) => sum + (p.size || 0), 0);
    const isIso = /\.iso$/i.test(primary.name);
    editions.push({
      key,
      primaryFile: primary.name,
      primaryPath: primary.path,
      tags: extractTags(primary.name),
      totalSize,
      isIso,
      parts,
    });
  }

  editions.sort((a, b) => {
    if (a.isIso !== b.isIso) return a.isIso ? 1 : -1;
    return b.totalSize - a.totalSize;
  });

  const orderedPrimaryFiles: string[] = [];
  for (const ed of editions) {
    for (const p of ed.parts) {
      orderedPrimaryFiles.push(p.name);
    }
  }

  return { editions, extras, orderedPrimaryFiles, bdmvStreamDir };
}
