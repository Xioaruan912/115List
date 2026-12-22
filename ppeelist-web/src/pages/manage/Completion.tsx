import { CaretDownIcon } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { completion, type FillRule, type FillStatus } from "../../api/completion";
import { toast } from "../../stores/toast";

const labels: Record<FillStatus["state"], string> = {
  waiting: "待搜索", searching: "搜索中", downloading: "等待下载完成",
  moving: "归位中", organizing: "整理核验中", verified: "已入库", review: "待复核",
};
const reasons: Record<string, string> = {
  busy: "目录忙", requested: "追番已提交", layout: "目录待核对", protected: "整理保护中",
  storage: "需要 115 存储", changed: "目录有变化", stage: "暂存不可用", submit: "提交失败",
  unavailable: "搜索暂不可用", notfound: "暂无资源", mismatch: "暂无匹配版本", empty: "下载未落盘",
};
function status(j: FillStatus) {
  if (j.state === "waiting" && j.attempts && j.next)
    return (reasons[j.reason ?? ""] ?? "等待重试") + " · " + new Date(j.next * 1000).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
  return labels[j.state];
}
function summary(r: FillRule) {
  if (r.blocked) return "目录或剧名待确认";
  if (r.paused) return "已暂停";
  const pending = r.jobs.filter(j => j.state !== "verified");
  if (!pending.length) return r.jobs.length ? `已入库 ${r.jobs.length} 集` : "暂无确认缺集";
  const active = pending.find(j => j.state !== "waiting");
  return `待补 ${pending.length} 集` + (active ? " · " + status(active) : "");
}

const key = ["admin", "completion"] as const;
export function Completion() {
  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState("");
  const [draft, setDraft] = useState<string | null>(null);
  const client = useQueryClient();
  const q = useQuery({ queryKey: key, queryFn: completion.read, refetchInterval: open ? 30_000 : 120_000 });
  const save = useMutation({
    mutationFn: completion.save,
    onMutate: () => client.cancelQueries({ queryKey: key }),
    onSuccess: (data, patch) => {
      client.setQueryData(key, data);
      if ("limit" in patch) setDraft(null);
    },
    onError: (error) => toast.error("补集规则保存失败", error),
  });
  const data = q.data;
  if (!data && q.isPending) return <div role="status" aria-label="正在读取补集规则" className="skeleton mb-5 h-16 rounded-xl" />;
  if (!data || q.isError) return (
    <div role="alert" className="mb-5 flex items-center gap-3">
      补集规则读取失败<button className="btn btn-line" onClick={() => void q.refetch()}>重试</button>
    </div>
  );
  const visible = data.shows.filter(r => (r.title + " " + r.year).toLowerCase().includes(term.trim().toLowerCase()));
  const pending = data.shows.reduce((n, r) => n + (r.paused || r.blocked ? 0 : r.jobs.filter(j => j.state !== "verified").length), 0);
  return (
    <section className="mb-6 rounded-2xl border border-line bg-surface px-4 sm:px-5" aria-label="智能补集">
      <div className="flex items-center gap-3 py-3">
        <button type="button" className="flex min-h-12 min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 rounded-lg text-left"
          aria-expanded={open} aria-controls="completion-rules" onClick={() => setOpen(!open)}>
          <span className="inline-flex items-center gap-2 font-semibold">自动补集<CaretDownIcon size={16} className={open ? "rotate-180" : ""} /></span>
          <span className="text-sm text-muted tabular-nums" role="status">
            {!data.enabled ? "已暂停" : data.reason || (data.used >= data.limit ? "今日已达上限" : `待补 ${pending} 集`)} · 今日 {data.used}/{data.limit}
          </span>
        </button>
        <button type="button" className="switch before:absolute before:-inset-x-1 before:-inset-y-3" role="switch" aria-label="自动补集" aria-checked={data.enabled}
          disabled={save.isPending} onClick={() => save.mutate({ enabled: !data.enabled })} />
      </div>
      <div hidden={!open} id="completion-rules" className="border-t border-line pb-2">
        <div className="flex flex-wrap items-center justify-between gap-3 py-4">
          <form className="flex flex-wrap items-center gap-2" onSubmit={e => { e.preventDefault(); if (draft) save.mutate({ limit: Number(draft) }); }}>
            <label className="flex items-center gap-2">每日上限
              <input className="h-11 w-20 rounded-lg border border-line bg-transparent px-2 tabular-nums" type="number" required min="1" max="100" step="1"
                value={draft ?? data.limit} onChange={e => setDraft(e.target.value)} />
            </label>
            <span>集</span>
            <span className="text-sm text-muted">UTC 零点重置</span>
            {draft && Number(draft) !== data.limit && <button className="btn btn-primary" disabled={save.isPending}>保存</button>}
          </form>
          <input type="search" aria-label="筛选补集剧集" placeholder="搜索剧名或年份" value={term} onChange={e => setTerm(e.target.value)}
            className="h-11 w-full rounded-lg border border-line bg-transparent px-3 sm:w-60" />
        </div>
        <div className="max-h-[52dvh] overflow-auto overscroll-contain">
          {visible.length === 0 && <p className="py-4 text-muted">{term ? "没有匹配的剧集" : "普通影视库暂无剧集"}</p>}
          {visible.map(r => (
            <div key={r.id} className="flex items-start gap-3 border-t border-line py-3">
              <details className="min-w-0 flex-1">
                <summary className="min-h-11 cursor-pointer rounded-md [overflow-wrap:anywhere]">
                  <span className="font-medium">{r.title}</span> {!!r.year && <span className="text-muted">{r.year}</span>}
                  <span className="mt-1 block text-sm text-muted">{summary(r)}</span>
                </summary>
                {!r.jobs.length && <p className="py-2 text-sm text-muted">{r.blocked ? "先确认影视库中的剧集归属" : "暂无补集任务"}</p>}
                {r.jobs.map(j => (
                  <div key={j.season + "/" + j.episode} className="flex flex-wrap justify-between gap-2 py-2 text-sm">
                    <span className="font-mono">S{String(j.season).padStart(2, "0")}E{String(j.episode).padStart(2, "0")}</span>
                    <span>{j.state === "waiting" ? "" : j.source === "115" ? "115 · " : j.source === "magnet" ? "磁力 · " : ""}{status(j)}</span>
                  </div>
                ))}
              </details>
              <button type="button" className="switch mt-2 before:absolute before:-inset-x-1 before:-inset-y-3" role="switch" aria-label={r.title + " 自动补集"} aria-checked={!r.paused && !r.blocked}
                disabled={r.blocked || save.isPending} onClick={() => save.mutate({ id: r.id, enabled: r.paused })} />
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
