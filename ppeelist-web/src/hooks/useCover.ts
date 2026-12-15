import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect, useState, useSyncExternalStore, type RefObject } from "react";
import { posterSrc, posters } from "../api/posters";
import { isFilm, kindOf, type Kind } from "../lib/kind";
import { parent } from "../lib/path";
import type { FsList } from "../lib/types";
import { dirKey, fetchDir } from "./useDir";

/**
 * What a folder looks like from outside: the first few thumbnails inside it and
 * what kind of things it holds. Covers are fetched for folders that sit on screen
 * for a moment, strictly one listing at a time (the 115 API is rate limited), and
 * remembered for half an hour so scrolling back costs nothing. The listing goes
 * into the query cache too, so opening the folder afterwards is instant.
 */
export interface Cover { thumbs: string[]; count: number; kinds: Kind[] }

const KEY = "ppeelist:covers";
const TTL = 30 * 60_000;
const MAX = 400;

type Stored = Record<string, Cover & { at: number }>;

function load(): Stored {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Stored;
    const now = Date.now();
    for (const key of Object.keys(raw)) if (now - raw[key].at > TTL) delete raw[key];
    return raw;
  } catch { return {}; }
}

let stored = load();
const failed = new Set<string>();
const listeners = new Set<() => void>();
let saveTimer = 0;

function remember(path: string, cover: Cover): void {
  stored = { ...stored, [path]: { ...cover, at: Date.now() } };
  const keys = Object.keys(stored);
  if (keys.length > MAX) for (const key of keys.sort((a, b) => stored[a].at - stored[b].at).slice(0, keys.length - MAX)) delete stored[key];
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => { try { localStorage.setItem(KEY, JSON.stringify(stored)); } catch { /* full: covers are a nicety */ } }, 400);
  for (const listener of listeners) listener();
}

export function coverFrom(list: FsList): Cover {
  const content = list.content ?? [];
  const thumbs: string[] = [];
  const kinds: Kind[] = [];
  for (const item of content) {
    if (item.thumb && thumbs.length < 4) thumbs.push(item.thumb);
    const kind = kindOf(item);
    if (!kinds.includes(kind) && kinds.length < 3) kinds.push(kind);
  }
  return { thumbs, count: content.length, kinds };
}

/**
 * A folder holding a single film ("最后孤岛" with "最后孤屋 (2026).mkv") gets that
 * film's poster: asking about the file lets the server pass its match on to the
 * folder, and the parent's posters are read again a moment later. No drive call.
 */
function adoptFilm(path: string, list: FsList, client: QueryClient): void {
  const films = (list.content ?? []).filter(item => !item.is_dir && isFilm(item));
  if (films.length !== 1 || (list.content ?? []).some(item => item.is_dir)) return;
  void posters.lookup(path, [films[0].name]).then(() => {
    window.setTimeout(() => void client.invalidateQueries({ queryKey: ["posters", parent(path)] }), 4000);
  }, () => undefined);
}

const AUX_OR_EPISODE_RE = /^(?:subs?|subtitles?|字幕|外挂字幕|中字字幕|extras?|bonus|featurettes?|behind\s*the\s*scenes|samples?|screenshots?|screens?|scans?|fonts?|artwork|booklets?|menus?|covers?|proof|liner|posters?|storyboards?|ncop|nced|pv|pvs|sp|specials?|ova|oad|trailers?|预告片?|花絮|特典|菜单|cds?|cd\s*\d+|disc\s*\d+)$/i;
const SINGLE_EP_TAG_RE = /(?:s\d{1,2}[ ._-]?e\d{1,3}|\b\d{1,2}x\d{2,3}\b|(?:^|[\s._\-\[])e[p]?\d{1,3}(?:$|[\s._\-\]])|第\s*\d{1,4}\s*[集话話])/i;

/**
 * A folder of films with no pictures of its own ("[周星驰] [原盘电影集]" holding
 * one folder per film) is covered with the posters of what it holds. Asks the
 * poster store only, once more a few seconds later if it was still looking.
 */
async function posterMosaic(path: string, list: FsList, cover: Cover): Promise<void> {
  const entries = (list.content ?? [])
    .filter(item => (item.is_dir || isFilm(item)) && !AUX_OR_EPISODE_RE.test(item.name.trim()) && !SINGLE_EP_TAG_RE.test(item.name))
    .slice(0, 2000)
    .map(item => ({ name: item.name, is_dir: item.is_dir, size: item.size }));
  if (!entries.length) return;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const found = await posters.lookup(path, entries, { fullListing: false });
      const thumbs = entries.map(entry => found.items[entry.name]?.poster).filter((src): src is string => !!src).slice(0, 4).map(src => posterSrc(src, "w185"));
      if (thumbs.length) { remember(path, { ...cover, thumbs }); return; }
      if (!found.pending) return;
    } catch { return; }
    await new Promise(resolve => setTimeout(resolve, 5000));
  }
}

const queue: { path: string; client: QueryClient }[] = [];
const queued = new Set<string>();
let running = false;

async function pump(): Promise<void> {
  if (running) return;
  running = true;
  while (queue.length) {
    const job = queue.pop()!; // newest first: what just scrolled into view
    queued.delete(job.path);
    if (stored[job.path] || failed.has(job.path)) continue;
    try {
      const cached = job.client.getQueryData<FsList>(dirKey(job.path));
      const list = cached ?? await fetchDir(job.path);
      if (!cached) job.client.setQueryData(dirKey(job.path), list);
      const cover = coverFrom(list);
      remember(job.path, cover);
      adoptFilm(job.path, list, job.client);
      if (!cover.thumbs.length) void posterMosaic(job.path, list, cover);
      if (!cached) await new Promise(resolve => setTimeout(resolve, 140));
    } catch {
      failed.add(job.path); // password-protected or unreadable: keep the plain folder
      for (const listener of listeners) listener();
    }
  }
  running = false;
}

function request(path: string, client: QueryClient): void {
  if (stored[path] || failed.has(path) || queued.has(path)) return;
  queued.add(path);
  queue.push({ path, client });
  if (queue.length > 24) queued.delete(queue.shift()!.path); // scrolled far past: drop the oldest
  void pump();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The cover for a folder once it has been on screen for a beat. */
export function useCover(path: string, ref: RefObject<Element | null>, enabled = true): Cover | null | undefined {
  const client = useQueryClient();
  const cover = useSyncExternalStore(subscribe, () => stored[path]);
  const gaveUp = useSyncExternalStore(subscribe, () => failed.has(path));
  const [seen, setSeen] = useState(false);

  useEffect(() => {
    const element = ref.current;
    if (!enabled || cover || seen || !element) return;
    let timer = 0;
    const observer = new IntersectionObserver(([entry]) => {
      clearTimeout(timer);
      if (entry.isIntersecting) timer = window.setTimeout(() => setSeen(true), 260);
    }, { rootMargin: "120px 0px" });
    observer.observe(element);
    return () => { observer.disconnect(); clearTimeout(timer); };
  }, [enabled, cover, seen, ref]);

  useEffect(() => {
    if (!enabled || cover || !seen) return;
    // Already listed (hovered or visited)? Then it is free.
    const cached = client.getQueryData<FsList>(dirKey(path));
    if (cached) remember(path, coverFrom(cached));
    else request(path, client);
  }, [enabled, cover, seen, path, client]);

  if (gaveUp) return null;
  return cover;
}

/** Keep covers fresh when a folder's listing changes in this tab. */
export function refreshCover(path: string, list: FsList): void {
  if (stored[path]) remember(path, coverFrom(list));
}
