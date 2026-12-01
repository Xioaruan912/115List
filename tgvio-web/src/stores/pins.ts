import { create } from "zustand";

const PINS_KEY = "tgvio-web:pinned-dirs";
const RECENT_KEY = "tgvio-web:recent-dirs";

function readList(key: string): string[] {
  try {
    const arr = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === "string" && x.startsWith("/")) : [];
  } catch {
    return [];
  }
}

function writeList(key: string, list: string[]): void {
  try { localStorage.setItem(key, JSON.stringify(list)); } catch { /* ignore */ }
}

interface PinsState {
  pinned: string[];
  recent: string[];
  togglePin: (path: string) => void;
  visit: (path: string) => void;
}

export const usePins = create<PinsState>(set => ({
  pinned: readList(PINS_KEY),
  recent: readList(RECENT_KEY),
  togglePin: path => set(state => {
    if (!path || path === "/") return state;
    const exists = state.pinned.includes(path);
    const next = exists ? state.pinned.filter(p => p !== path) : [path, ...state.pinned].slice(0, 12);
    writeList(PINS_KEY, next);
    return { pinned: next };
  }),
  visit: path => set(state => {
    if (!path || path === "/" || path.startsWith("/@")) return state;
    if (state.recent[0] === path) return state;
    const next = [path, ...state.recent.filter(p => p !== path)].slice(0, 10);
    writeList(RECENT_KEY, next);
    return { recent: next };
  }),
}));
