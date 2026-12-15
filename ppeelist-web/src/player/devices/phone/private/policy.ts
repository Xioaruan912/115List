import type { VideoFit } from "../../../../lib/playerPrefs";

export const defaults = {
  hand: "right",
  action: "star",
  sound: "session",
  muted: true,
  twoTap: false,
  light: true,
  clean: false,
  smartCrop: true,
  hold: 2,
  shortSpeed: 1,
  longSpeed: 1,
  longFit: "contain" as VideoFit,
  wide: "contain" as VideoFit,
  tall: "contain" as VideoFit,
  saver: false,
  loop: false,
};
export type Options = typeof defaults;
export function phoneBudget(level: "off" | "light" | "full", type?: string) {
  if (level === "off" || type === "none") return "off";
  return level === "full" && (type === "wifi" || type === "ethernet") ? "full" : "light";
}
export function resumeAt(at: number, explicit?: number) {
  return explicit === undefined ? Math.max(0, at - 4) : at;
}
export function shiftItem<T>(items: T[], from: number, to: number) {
  if (from === to || Math.min(from, to) < 0 || Math.max(from, to) >= items.length) return items;
  const next = items.slice();
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}
export function diversify<T extends { key: string; tags?: string[] }>(ranked: T[], skip: Set<string>) {
  const result: T[] = [];
  const pool = ranked.filter((x) => !skip.has(x.key));
  for (let i = 0; i < pool.length; i++) {
    const tag = result.at(-1)?.tags?.[0];
    if (tag && tag === pool[i].tags?.[0]) {
      for (let j = i + 1; j < Math.min(i + 7, pool.length); j++) {
        if (pool[j].tags?.[0] !== tag) {
          [pool[j], pool[i]] = [pool[i], pool[j]];
          break;
        }
      }
    }
    result.push(pool[i]);
  }
  return result;
}

// Anchor at the moment the finger crosses the fine-scrub threshold.
export function fineSeek(
  st: { fine?: { x: number; at: number } },
  x: number,
  y: number,
  coarse: number,
  start: number,
) {
  if (Math.abs(x) < 7 && Math.abs(y) < 23) {
    st.fine = undefined;
    return start;
  }
  if (y < -44 && !st.fine) st.fine = { x, at: coarse };
  if (st.fine) return Math.round(st.fine.at + (x - st.fine.x) / 12);
  return coarse;
}
