import { get, post } from "../lib/api";

export interface SubtitleResult {
  id: number;
  name: string;
  video?: string;
  lang?: string;
  type?: string;
  score?: number;
  uploaded?: string;
  provider?: string;
  ref?: string;
  direct_file?: string;
}
export interface SubtitleFile { name: string; size?: string }
export interface EmbeddedSubtitleStream {
  index: number;
  codec: string;
  lang?: string;
  title?: string;
  label: string;
  bitmap: boolean;
  format?: string;
  extractable: boolean;
}

export interface SubtitleBatchSaved { video: string; name: string }
export interface SubtitleBatchResult { saved: SubtitleBatchSaved[]; skipped: number; errors?: string[] }
export interface SubtitleAutoSeasonResult extends SubtitleBatchResult {
  pack_id: number;
  pairs?: {video:string;file:string}[];
  lang?:string;
  pack_name: string;
  matched: number;
  total_videos: number;
}

/** Subtitles from Assrt, Xunlei, 115 Cloud, optional SubDL, and embedded track extraction. */
export const onlineSubtitles = {
  status: () => get<{ enabled: boolean; assrt_enabled?: boolean }>("/ppeelist/subtitles/status"),
  search: (path: string, password: string, q = "") => post<{ items: SubtitleResult[] }>("/ppeelist/subtitles/search", { path, password, q }),
  files: (id: number) => post<{ items: SubtitleFile[] | null }>("/ppeelist/subtitles/files", { id }),
  save: (path: string, password: string, id: number, file: string, lang = "", replace_existing = true) =>
    post<{ name: string }>("/ppeelist/subtitles/save", { path, password, id, file, lang, replace_existing }),
  saveBatch: (dir: string, password: string, id: number, lang: string, items: { video: string; file: string }[], replace_existing = true) =>
    post<SubtitleBatchResult>("/ppeelist/subtitles/save-batch", { dir, password, id, lang, items, replace_existing }),
  autoSeason: (dir: string, password: string, q = "", replace_existing = true) =>
    post<SubtitleAutoSeasonResult>("/ppeelist/subtitles/auto-season", { dir, password, q, replace_existing }),
  upload: (path: string, password: string, filename: string, content: string, replace_existing = false) =>
    post<{ name: string }>("/ppeelist/subtitles/upload", { path, password, filename, content, replace_existing }),
  embedded: (path: string, password: string) =>
    post<{ streams: EmbeddedSubtitleStream[] }>("/ppeelist/subtitles/embedded", { path, password }),
  extractEmbedded: (path: string, password: string, index: number, replace_existing = false) =>
    post<{ name: string }>("/ppeelist/subtitles/extract-embedded", { path, password, index, replace_existing }),
};

const EP_SXXEYY = /s(\d{1,2})\s*e(\d{1,4})/i;
const EP_CN = /第\s*(\d{1,3})\s*[集话話]/;
const EP_TAG = /(?:^|[\s._\-\[(])e[p]?(\d{1,4})(?:$|[\s._\-\]])/i;
const EP_SEASON = /第\s*(\d{1,2})\s*[季部]|season\s*(\d{1,2})|\bs(\d{1,2})\b/i;

function parseEpisodeTag(name: string, defaultSeason = 0): { season: number; ep: number } {
  const m1 = EP_SXXEYY.exec(name);
  if (m1) return { season: Number(m1[1]), ep: Number(m1[2]) };
  const sMatch = EP_SEASON.exec(name);
  const season = sMatch ? Number(sMatch[1] || sMatch[2] || sMatch[3] || 0) : defaultSeason;
  const m2 = EP_CN.exec(name) || EP_TAG.exec(name);
  if (m2) return { season, ep: Number(m2[1]) };
  const bare = name.replace(/\.[a-z0-9]{2,4}$/i, "").match(/(?:^|[\s._\-\[(])(\d{1,3})(?:v\d)?(?:$|[\s._\-\]])/i);
  if (bare) {
    const n = Number(bare[1]);
    if (n > 0 && n < 200 && n !== 108 && n !== 720 && n !== 480) return { season, ep: n };
  }
  return { season, ep: 0 };
}

function subFileRank(name: string): number {
  const low = name.toLowerCase();
  let score = 20;
  if (/(双语|简英|chs&eng|chs\.eng)/i.test(low)) score = 50;
  else if (/(简|chs|\.sc\.)/i.test(low)) score = 40;
  else if (/(繁|cht|\.tc\.)/i.test(low)) score = 30;
  else if (/(\.zh|\.chi)/i.test(low)) score = 25;
  else if (/(\.eng|\.en\.)/i.test(low)) score = 10;
  if (/\.(ass|ssa)$/i.test(low)) score += 5;
  else if (/\.srt$/i.test(low)) score += 3;
  return score;
}

/** True when a subtitle filename matches the active episode (and season when both specify one). */
export function isMatchingEpisodeFile(videoName: string, subFileName: string, dirName = ""): boolean {
  const sMatch = EP_SEASON.exec(dirName);
  const defSeason = sMatch ? Number(sMatch[1] || sMatch[2] || sMatch[3] || 0) : 0;
  const v = parseEpisodeTag(videoName, defSeason);
  const c = parseEpisodeTag(subFileName);
  if (v.ep <= 0 || c.ep !== v.ep) return false;
  if (v.season > 0 && c.season > 0 && c.season !== v.season) return false;
  return true;
}

/** Client-side preview matching season episodes to subtitle files in a pack. */
export function matchEpisodeSubtitles(
  videos: string[],
  subFiles: SubtitleFile[],
  dirName = "",
): { video: string; file: string; ep: number }[] {
  const sMatch = EP_SEASON.exec(dirName);
  const defSeason = sMatch ? Number(sMatch[1] || sMatch[2] || sMatch[3] || 0) : 0;
  const parsedSubs = subFiles
    .map(f => ({ name: f.name, ...parseEpisodeTag(f.name), rank: subFileRank(f.name) }))
    .filter(s => s.ep > 0);
  if (!parsedSubs.length) return [];

  const out: { video: string; file: string; ep: number }[] = [];
  for (const v of videos) {
    const { season: vs, ep: ve } = parseEpisodeTag(v, defSeason);
    if (ve <= 0) continue;
    let best: typeof parsedSubs[number] | null = null;
    for (const cand of parsedSubs) {
      if (cand.ep !== ve) continue;
      if (vs > 0 && cand.season > 0 && cand.season !== vs) continue;
      if (!best || cand.rank > best.rank) best = cand;
    }
    if (best) out.push({ video: v, file: best.name, ep: ve });
  }
  return out;
}

export const subtitleAdmin = {
  get: () => get<{ token_set: boolean; token_hint: string }>("/admin/ppeelist/subtitles"),
  set: (token: string) => post<{ token_set: boolean; token_hint: string }>("/admin/ppeelist/subtitles", { token }),
  test: () => post<{ quota: number }>("/admin/ppeelist/subtitles/test"),
};

// Metadata fit, not a claim that the audio has been synchronised.
export function subtitleFit(video:string,result:SubtitleResult){
  const label=[result.name,result.video,result.lang].join(" ");
  const episode=parseEpisodeTag(video);
  const target=parseEpisodeTag(label);
  const source=(s:string)=>s.toLowerCase().match(/web[ ._-]?(?:dl|rip)|blu[ ._-]?ray|bdrip|hdtv/)?.[0].replace(/[ ._-]/g,"");
  const fps=(s:string)=>s.match(/(?:23\.976|24|25|29\.97|30)(?=\s*fps)/i)?.[0];
  let score=30;
  if(episode.ep && target.ep)score+=isMatchingEpisodeFile(video,label)?30:-50;
  if(/双语|简英|简体|繁体|中文|chs|cht|chi\b/i.test(label))score+=20;
  if(source(video)&&source(label))score+=source(video)===source(label)?12:-10;
  if(fps(video)&&fps(label))score+=fps(video)===fps(label)?8:-25;
  return Math.max(0,Math.min(100,score));
}
