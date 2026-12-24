import { useQuery } from "@tanstack/react-query";
import { motion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { LibraryItem, NewsItem } from "../api/posters";
import { get } from "../lib/api";
import { spring } from "../lib/motion";
import { Sheet } from "./Sheet";

type Change = { id: string; label: string; at: number };
type History = { quality: Record<string, boolean>; gaps: Record<string, number[]>; events: Change[] };
const key = (item: LibraryItem) => item.kind + "/" + item.id;
const read = (scope: string): History => {
  try {
    const h = JSON.parse(localStorage.getItem(scope + ":updates") || "null");
    if (h?.quality && h.gaps && Array.isArray(h.events)) return h;
  } catch {
    /* storage unavailable */
  }
  return { quality: {}, gaps: {}, events: [] };
};
// Store only title IDs, never directory names. Missing gap rows alone are not proof of a completed download.
export function useUpdateHistory(scope: string, items: LibraryItem[], gaps: Record<string, number[]> | undefined) {
  useEffect(() => {
    if (!items.length) return;
    const prev = read(scope);
    const now = Date.now();
    const next: History = {
      quality: {},
      gaps: gaps ? {} : prev.gaps,
      events: prev.events.filter((x) => x.at > now - 30 * 86400000),
    };

    for (const item of items) {
      const id = key(item);

      if (item.uhd && prev.quality[id] === false) next.events.unshift({ id, label: "画质升级至 4K", at: now });
      next.quality[id] = !!item.uhd;
    }
    for (const [k, episodes] of Object.entries(gaps ?? {})) {
      const id = k.slice(0, k.lastIndexOf("/"));
      if (next.quality[id] === undefined) continue;
      const found = new Set(episodes);
      const filled = prev.gaps[k]?.filter((n) => found.has(n));
      if (filled?.length)
        next.events.unshift({
          id,
          label: "第 " + k.split("/")[2] + " 季已补第 " + filled.join("、") + " 集",
          at: now,
        });
      next.gaps[k] = Array.from({ length: Math.max(...found) }, (_, i) => i + 1).filter((n) => !found.has(n));
    }
    next.events = next.events.slice(0, 80);
    try {
      localStorage.setItem(scope + ":updates", JSON.stringify(next));
    } catch {
      /* optional */
    }
  }, [items, gaps, scope]);
}
export const arrivalDate = (at: number) =>
  at > 0 ? new Date(at < 1e11 ? at * 1000 : at).toLocaleDateString("zh-CN") : "时间未知";
export function LibraryUpdates({
  shown = true,
  items,
  news,
  scope,
  admin,
  open,
  close,
  describe,
}: {
  shown?: boolean;
  describe: (n: NewsItem) => { head: string; tail: string };
  items: LibraryItem[];
  news: NewsItem[];
  scope: string;
  admin: boolean;
  open: (x: LibraryItem) => void;
  close: () => void;
}) {
  const [tab, setTab] = useState(0);
  const health = useQuery({
    queryKey: ["relay-health", scope],
    enabled: shown && admin && tab === 3,
    retry: false,
    queryFn: () =>
      get<{ requests: number; failures: number; retries: number; bytes: number }>("/admin/ppeelist/playback-health"),
  });
  const h = health.data;
  const lastRowsRef = useRef<{ item?: LibraryItem; title: string; label: string }[]>([]);
  const rows = useMemo(() => {
    if (!shown) return lastRowsRef.current;
    const lookup = new Map(items.map((item) => [key(item), item]));
    const computed =
      tab === 0
        ? [...items]
            .sort((a, b) => b.at - a.at)
            .slice(0, 50)
            .map((item) => ({ item, title: item.title, label: arrivalDate(item.at) }))
        : tab === 1
          ? news.map((n) => ({
              item: items.find((i) => i.path === n.dir || (i.kind === "tv" && i.id === n.id && !!n.season)),
              title: n.title,
              label: [describe(n).head, describe(n).tail].filter(Boolean).join(" · "),
            }))
          : read(scope).events.flatMap((e) => {
              const item = lookup.get(e.id);
              return item ? [{ item, title: item.title, label: e.label }] : [];
            });
    lastRowsRef.current = computed;
    return computed;
  }, [shown, tab, items, news, scope, describe]);
  const tabLabels = ["入库", "追剧", "补集与升级", ...(admin ? ["中转"] : [])];
  return (
    <Sheet open={shown} onClose={close} title="更新中心" width={540}>
      <div role="group" aria-label="更新分类" className="flex gap-1 overflow-x-auto rounded-[12px] bg-surface p-1 hairline">
        {tabLabels.map((label, i) => {
          const active = tab === i;
          return (
            <button
              key={label}
              type="button"
              aria-pressed={active}
              onClick={() => setTab(i)}
              className={`relative h-9 min-w-fit flex-1 whitespace-nowrap rounded-[9px] px-2.5 text-[13px] font-medium transition-colors touch:h-11 ${
                active ? "text-accent-ink" : "text-muted hover:text-ink"
              }`}
            >
              {active && <motion.span layoutId="library-updates-tab" className="absolute inset-0 rounded-[9px] bg-accent" transition={spring.snappy} />}
              <span className="relative">{label}</span>
            </button>
          );
        })}
      </div>
      {tab === 3 ? (
        <div className="mt-4 text-sm">
          <h3>小幻中转 · 本次服务启动以来</h3>
          {h ? (
            <dl>
              {Object.entries({
                请求次数: h.requests,
                重新取链: h.retries,
                失败次数: h.failures,
                已转发: (h.bytes / 1048576).toFixed(1) + " MiB",
              }).map(([k, v]) => (
                <div key={k} className="flex justify-between border-b border-line py-3">
                  <dt>{k}</dt>
                  <dd className="tabular">{v}</dd>
                </div>
              ))}
            </dl>
          ) : health.isError ? (
            <button className="btn btn-line mt-3" onClick={() => void health.refetch()}>
              重新加载
            </button>
          ) : (
            <p className="mt-3 text-muted">正在读取…</p>
          )}
        </div>
      ) : rows.length ? (
        <div className="mt-2 divide-y divide-line">
          {rows.map(({ item, title, label }, i) => (
            <button
              key={i}
              type="button"
              disabled={!item}
              className="flex min-h-13 w-full items-center justify-between gap-4 rounded-[10px] px-2 py-2.5 text-left text-sm transition-colors enabled:hover:bg-[var(--hover)] disabled:text-muted"
              onClick={() => item && open(item)}
            >
              <span className="min-w-0 truncate font-medium">{title}</span>
              <span className="max-w-[55%] shrink-0 truncate text-right text-[13px] text-muted tabular">{label}</span>
            </button>
          ))}
        </div>
      ) : (
        <p className="py-10 text-center text-sm text-muted">
          {tab === 2 ? "本设备暂无补集或画质升级记录" : "暂无更新"}
        </p>
      )}
    </Sheet>
  );
}
