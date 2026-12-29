import { CaretDownIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useMutation, useMutationState, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "wouter";
import { completion, type FillPatch, type FillRule, type FillStatus } from "../../api/completion";
import { useSession } from "../../stores/session";
import { toast } from "../../stores/toast";
import { SettingSearch } from "./Directory";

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
  const active = pending.find(j => j.state === "review") ?? pending.find(j => j.state !== "waiting");
  if (active) return `待补 ${pending.length} 集 · ` + status(active);
  const waitingRetry = pending
    .filter(j => j.attempts && j.next)
    .sort((a, b) => (a.next ?? 0) - (b.next ?? 0))[0];
  return `待补 ${pending.length} 集` + (waitingRetry ? " · " + status(waitingRetry) : "");
}

function reasonHref(reason?: string): string | null {
  if (!reason) return null;
  if (reason.includes("影视库")) return "/@manage/settings/library";
  if (reason.includes("手动整理") || reason.includes("资源搜索")) return "/@manage/settings/resources";
  return null;
}

export function Completion() {
  const userId = useSession(s => s.me?.id ?? 0);
  const key = ["admin", "completion", userId] as const;
  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState("");
  const [draft, setDraft] = useState<string | null>(null);
  const pendingWrites = useMutationState({
    filters: { mutationKey: key, status: "pending" },
    select: mutation => mutation.state.variables as FillPatch,
  });
  const savingLimit = pendingWrites.some(patch => "limit" in patch);
  const savingGlobal = pendingWrites.some(patch => !("limit" in patch) && !patch.id);
  const client = useQueryClient();
  const q = useQuery({
    queryKey: key,
    queryFn: completion.read,
    refetchInterval: query => (query.state.status === "error" ? false : open ? 30_000 : 120_000),
  });
  const save = useMutation({
    mutationKey: key,
    // Every write returns the entire rule set. Serialize across both views.
    scope: { id: "manage-completion-" + userId },
    networkMode: "always",
    mutationFn: async (patch: FillPatch) => {
      await client.cancelQueries({ queryKey: key });
      if ((useSession.getState().me?.id ?? 0) !== userId) throw new Error("登录状态已变化");
      return completion.save(patch);
    },
    onSuccess: async (data, patch) => {
      await client.cancelQueries({ queryKey: key });
      if ((useSession.getState().me?.id ?? 0) !== userId) return;
      client.setQueryData(key, data);
      if ("limit" in patch) setDraft(null);
    },
    onError: (error) => toast.error("补集规则保存失败", error),
  });
  const data = q.data;
  if (!data && q.isPending) return <div role="status" aria-label="正在读取补集规则" className="skeleton mb-5 h-16 rounded-2xl" />;
  if (!data || q.isError) return (
    <div role="alert" className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line bg-surface px-4 py-3 text-sm text-danger">
      <span className="inline-flex items-center gap-2"><WarningCircleIcon size={16} weight="fill" aria-hidden />补集规则读取失败</span>
      <button type="button" className="btn btn-line h-9 px-3.5 text-[13px]" onClick={() => void q.refetch()}>重试</button>
    </div>
  );
  const visible = data.shows.filter(r => (r.title + " " + r.year).toLowerCase().includes(term.trim().toLowerCase()));
  const pending = data.shows.reduce((n, r) => n + (r.paused || r.blocked ? 0 : r.jobs.filter(j => j.state !== "verified").length), 0);
  const globalLink = reasonHref(data.reason);
  const draftDirty = draft !== null && draft !== String(data.limit);
  const draftValid = draft !== null && draft.trim() !== "" && Number.isInteger(Number(draft)) && Number(draft) >= 1 && Number(draft) <= 100;
  return (
    <section className="mb-6 rounded-2xl border border-line bg-surface px-4 sm:px-5" aria-label="智能补集">
      <div className="flex items-center gap-3 py-3">
        <button type="button" className="flex min-h-12 min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 rounded-lg text-left"
          aria-expanded={open} aria-controls="completion-rules" onClick={() => setOpen(!open)}>
          <span className="inline-flex items-center gap-2 font-semibold">自动补集<CaretDownIcon size={16} className={`transition-transform duration-200 ${open ? "rotate-180" : ""}`} /></span>
          <span className="text-sm text-muted tabular" role="status">
            {!data.enabled ? "已暂停" : data.reason || (data.used >= data.limit ? "今日已达上限" : `待补 ${pending} 集`)} · 今日 {data.used}/{data.limit}
          </span>
        </button>
        {globalLink && data.enabled && (
          <Link href={globalLink} className="shrink-0 text-sm text-accent-text hover:underline max-sm:hidden">去设置</Link>
        )}
        <button type="button" className="switch shrink-0 before:absolute before:-inset-x-1 before:-inset-y-3" role="switch" aria-label="自动补集" aria-checked={data.enabled}
          disabled={savingGlobal} onClick={() => save.mutate({ enabled: !data.enabled })} />
      </div>
      <div hidden={!open} id="completion-rules" className="border-t border-line pb-2">
        {globalLink && data.enabled && (
          <div className="pt-3 sm:hidden">
            <Link href={globalLink} className="inline-flex min-h-9 items-center text-sm font-medium text-accent-text hover:underline">前往设置 →</Link>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-3 py-4">
          <form className="flex flex-wrap items-center gap-2" onSubmit={e => { e.preventDefault(); if (!savingLimit && draftDirty && draftValid) save.mutate({ limit: Number(draft) }); }}>
            <label className="flex items-center gap-2 text-sm">每日上限
              <input className="field h-10 w-20 px-2 text-center tabular [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                type="number" disabled={savingLimit} required min="1" max="100" step="1"
                value={draft ?? data.limit} onChange={e => setDraft(e.target.value)} />
            </label>
            <span className="text-sm">集</span>
            <span className="text-sm text-muted">UTC 零点重置</span>
            {draftDirty && (
              <>
                <button type="submit" className="btn btn-primary h-9 px-3.5 text-[13px]" disabled={!draftValid || savingLimit}>保存</button>
                <button type="button" className="btn btn-ghost h-9 px-2.5 text-[13px]" disabled={savingLimit} onClick={() => setDraft(null)}>还原</button>
              </>
            )}
          </form>
          <div className="w-full sm:w-64">
            <SettingSearch label="筛选补集剧集" placeholder="搜索剧名或年份" query={term} setQuery={setTerm} />
          </div>
        </div>
        <div className="max-h-[52dvh] overflow-auto overscroll-contain">
          {visible.length === 0 && <p className="py-4 text-sm text-muted">{term ? "没有匹配的剧集" : "普通影视库暂无剧集"}</p>}
          {visible.map(r => {
            const hasReview = r.jobs.some(j => j.state === "review");
            return (
              <div key={r.id} className="flex items-start gap-3 border-t border-line py-3">
                <details className="group min-w-0 flex-1">
                  <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 rounded-md [overflow-wrap:anywhere] [&::-webkit-details-marker]:hidden">
                    <span className="min-w-0 flex-1">
                      <span className="font-medium">{r.title}</span> {!!r.year && <span className="text-muted tabular">{r.year}</span>}
                      <span className={`mt-1 block text-sm ${hasReview && !r.paused && !r.blocked ? "font-medium text-danger" : "text-muted"}`}>{summary(r)}</span>
                    </span>
                    <CaretDownIcon size={14} className="shrink-0 text-muted transition-transform duration-200 group-open:rotate-180" aria-hidden />
                  </summary>
                  {!r.jobs.length && (
                    <p className="py-2 text-sm text-muted">
                      {r.blocked ? <>先确认影视库中的剧集归属 · <Link href="/@library" className="text-accent-text hover:underline">前往片库核对</Link></> : "暂无补集任务"}
                    </p>
                  )}
                  {r.jobs.map(j => (
                    <div key={j.season + "/" + j.episode} className="flex flex-wrap justify-between gap-2 py-2 text-sm">
                      <span className="font-mono tabular">S{String(j.season).padStart(2, "0")}E{String(j.episode).padStart(2, "0")}</span>
                      <span className={j.state === "review" ? "font-medium text-danger" : "text-muted"}>
                        {j.state === "waiting" ? "" : j.source === "115" ? "115 · " : j.source === "magnet" ? "磁力 · " : ""}{status(j)}
                      </span>
                    </div>
                  ))}
                </details>
                <button type="button" className="switch mt-2 shrink-0 before:absolute before:-inset-x-1 before:-inset-y-3" role="switch" aria-label={r.title + " 自动补集"} aria-checked={!r.paused && !r.blocked}
                  disabled={r.blocked || pendingWrites.some(patch => "id" in patch && patch.id === r.id) || savingGlobal} onClick={() => save.mutate({ id: r.id, enabled: r.paused })} />
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
