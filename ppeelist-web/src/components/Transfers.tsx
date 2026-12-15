import { ArrowClockwiseIcon, CheckCircleIcon, PauseIcon, PlayIcon, TrashIcon, WarningCircleIcon, XIcon, CircleNotchIcon } from "@phosphor-icons/react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type Ref } from "react";
import { createPortal } from "react-dom";
import { offlineClean, tasks, TASK_TYPES, type TaskType } from "../api/admin";
import { useIsMobile } from "../hooks/useMedia";
import { formatBytes, formatDate, formatDuration, formatRate } from "../lib/format";
import type { StagedSnapshot, UploadTask } from "../lib/upload";
import { kindOf } from "../lib/kind";
import { spring } from "../lib/motion";
import type { TaskInfo } from "../lib/types";
import { toast, useToasts } from "../stores/toast";
import { directorySelectionActor, useUi } from "../stores/ui";
import { useProfiles } from "../stores/profiles";
import { useSession } from "../stores/session";
import { isAdmin } from "../lib/perm";
import { isTerminalUploadTask, localUploadRows, useUploads, type UploadJob } from "../stores/uploads";
import { KindIcon } from "./KindIcon";
import { reason } from "../lib/errors";
import { taskName } from "../lib/taskName";
import { transferStatusLabels, type TransferStatus } from "../lib/operationResults";
import { canRetryTaskRead, clearSuccessfulGroups, taskReadBackoff } from "../lib/transferPanelPolicy";
import { clearReceiptHistory, readReceiptHistory, receiptHistoryRevision, RECEIPT_TTL_MS, subscribeReceiptHistory } from "../lib/transferReceiptHistory";
import { transferReceiptScope } from "../lib/transferReceiptScope";
import { directoryCopyStatus } from "../lib/directoryCopyStatus";
import { matchingTransferTasks, transferTaskLookupState, type TransferTaskLink } from "../lib/transferTaskLink";
import { needText, organize } from "../api/organize";
import { undoRun } from "../lib/undo";
import { encodePath } from "../lib/path";
import { navigate } from "wouter/use-browser-location";
import { Sheet } from "./Sheet";

function Bar({ value, tone = "accent" }: { value: number; tone?: "accent" | "danger" | "muted" }) {
  const color = tone === "danger" ? "var(--danger)" : tone === "muted" ? "var(--faint)" : "var(--accent)";
  return (
    <div className="h-1 overflow-hidden rounded-full bg-line">
      <motion.div className="h-full origin-left rounded-full" style={{ background: color }}
        initial={{ scaleX: 0 }} animate={{ scaleX: Math.max(0, Math.min(1, value)) }} transition={spring.soft} />
    </div>
  );
}

function uploadTaskLabel(task: UploadTask): string {
  const state = task.state;
  if (state === 0) return "已交给服务器，排队中";
  if (state === 1) return `服务器正在写入网盘${typeof task.progress === "number" ? ` ${Math.floor(task.progress)}%` : ""}`;
  if (state === 2) return "已完成";
  if (state === 4) return "服务器已取消";
  if (state === 7) return "服务器任务失败";
  return state !== undefined && STATE_LABEL[state] ? `服务器任务：${STATE_LABEL[state]}` : "已交给服务器，状态未确认";
}

function JobRow({ job, observed, onTasks }: { job: UploadJob; observed: boolean; onTasks: () => void }) {
  const { cancel, retry } = useUploads.getState();
  const [overwrite, setOverwrite] = useState(false);
  const fraction = job.phase === "storing" ? job.storage / 100 : job.size ? job.sent / job.size : 1;
  const name = job.name.split("/").pop() ?? job.name;
  let status: React.ReactNode;
  if (job.state === "queued") status = "等待中";
  else if (job.state === "running") status = job.phase === "storing" ? `写入网盘 ${Math.round(job.storage)}%` : `${formatBytes(job.sent)} / ${formatBytes(job.size)}${job.rate ? `，${formatRate(job.rate)}` : ""}`;
  else if (job.state === "done") status = <span className="text-accent-text">已完成，{formatBytes(job.size)}</span>;
  else if (job.state === "canceled") status = "已取消";
  else if (job.state === "server" && job.task) status = `${uploadTaskLabel(job.task)}${observed ? "" : "（上次状态）"}`;
  else if (job.state === "accepted") status = "服务器已接收，尚未确认写入网盘";
  else if (job.state === "uncertain") status = job.error || "上传结果未确认，请先核对任务和文件";
  else status = <span className="text-danger" title={job.error}>{job.exists ? "已有同名文件" : job.retryBlocked ? job.error : reason(job.error)}</span>;
  return (
    <motion.li layout className="flex items-center gap-3 rounded-xl px-2 py-2.5" initial={{ opacity: 0, y: 12, scale: 0.96 }} animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, x: 40, transition: { duration: 0.2 } }} transition={spring.snappy}>
      <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-surface text-muted hairline">
        {job.state === "done" ? <motion.span initial={{ scale: 0, rotate: -40 }} animate={{ scale: 1, rotate: 0 }} transition={spring.pop}><CheckCircleIcon size={18} weight="fill" className="text-accent-text" /></motion.span>
          : job.state === "error" ? <WarningCircleIcon size={18} weight="fill" className="text-danger" />
          : <KindIcon kind={kindOf({ name, is_dir: false, type: 0 })} size={17} />}
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13.5px] font-medium" title={job.name}>{name}</p>
        <p className="mb-1.5 truncate text-[12px] text-muted tabular">{status}</p>
        {(job.state === "running" || job.state === "queued") && <Bar value={fraction} tone={job.state === "queued" ? "muted" : "accent"} />}
      </div>
      {(job.state === "running" || job.state === "queued") && <button className="icon-btn size-8" onClick={() => cancel(job.id)} aria-label="取消"><XIcon size={15} /></button>}
      {(job.state === "error" || job.state === "canceled") && !job.retryBlocked && (
        job.exists
          ? <button className="btn btn-line h-8 px-2.5 text-[12.5px]" onClick={() => setOverwrite(true)}>覆盖</button>
          : <button className="icon-btn size-8" onClick={() => retry(job.id)} aria-label="重试"><ArrowClockwiseIcon size={15} /></button>
      )}
      {(job.state === "server" || job.state === "accepted" || job.state === "uncertain") &&
        <button type="button" className="btn btn-ghost shrink-0 px-2 text-[12px]" onClick={onTasks}>查看任务</button>}
      <Sheet open={overwrite} onClose={() => setOverwrite(false)} title="覆盖同名文件？"
        footer={<><button type="button" className="btn btn-ghost" autoFocus onClick={() => setOverwrite(false)}>取消</button>
          <button type="button" className="btn btn-danger" onClick={() => { setOverwrite(false); retry(job.id, true); }}>确认覆盖</button></>}>
        <p className="break-all text-[13px]">上传「{name}」并替换目标目录中的同名文件。</p>
      </Sheet>
    </motion.li>
  );
}

const STATE_LABEL: Record<number, string> = { 0: "等待", 1: "运行中", 2: "已完成", 3: "取消中", 4: "已取消", 5: "出错，将重试", 6: "失败中", 7: "失败", 8: "等待重试", 9: "准备重试" };
const RUNNING = new Set([0, 1, 3, 5, 6, 8, 9]);
const clearingScopes = new Set<string>();
const clearingListeners = new Set<() => void>();
function subscribeClearing(listener: () => void) {
  clearingListeners.add(listener);
  return () => { clearingListeners.delete(listener); };
}
function markClearing(actor: string, active: boolean) {
  if (active) clearingScopes.add(actor);
  else clearingScopes.delete(actor);
  clearingListeners.forEach(listener => listener());
}

/**
 * Server tasks, live: the unfinished ones every 2 s (they move), the finished
 * ones every 15 s and right after something finishes. Shared by the transfer
 * panel and 管理 › 任务, so the tab can count what is running.
 */
export function useServerTasks() {
  const client = useQueryClient();
  const actor = directorySelectionActor();
  const clearing = useSyncExternalStore(subscribeClearing, () => !!actor && clearingScopes.has(actor), () => false);
  const refreshType = useCallback((type: TaskType) =>
    client.invalidateQueries({ queryKey: ["tasks", type] }, { cancelRefetch: false }), [client]);
  const read = async (type: TaskType, kind: "done" | "undone", signal: AbortSignal) => {
    const result = await tasks[kind](type, signal);
    if (result !== null && !Array.isArray(result)) throw new Error("服务器任务响应格式不正确");
    return result ?? [];
  };
  const undone = useQueries({
    queries: TASK_TYPES.map(([type]) => ({ queryKey: ["tasks", type, "undone"],
      queryFn: ({ signal }: { signal: AbortSignal }) => read(type, "undone", signal),
      refetchInterval: (q: { state: { status: string } }) => q.state.status === "error" ? false : 2000,
      retry: canRetryTaskRead, retryDelay: taskReadBackoff, refetchOnWindowFocus: false })),
  });
  const done = useQueries({
    queries: TASK_TYPES.map(([type]) => ({ queryKey: ["tasks", type, "done"],
      queryFn: ({ signal }: { signal: AbortSignal }) => read(type, "done", signal),
      refetchInterval: (q: { state: { status: string } }) => q.state.status === "error" ? false : 15_000,
      retry: canRetryTaskRead, retryDelay: taskReadBackoff, refetchOnWindowFocus: false })),
  });
  const readFailed = (result: { isError: boolean; failureReason: unknown }) => result.isError || !!result.failureReason;
  // Refresh only the type that lost a running task, without resetting another
  // type's read-backoff or confusing a read failure with a task finishing.
  const running = undone.reduce((sum, result) => sum + new Set((result.data ?? []).map(task => task.id)).size, 0);
  const lastRunning = useRef<{ actor: string | null; ids: Map<TaskType, Set<string>> }>({ actor, ids: new Map() });
  useEffect(() => {
    if (lastRunning.current.actor !== actor) lastRunning.current = { actor, ids: new Map() };
    if (!actor) return;
    TASK_TYPES.forEach(([type], index) => {
      const result = undone[index];
      if (!result.isSuccess || readFailed(result)) return;
      const next = new Set(result.data.map(task => task.id));
      const previous = lastRunning.current.ids.get(type);
      if (previous && [...previous].some(id => !next.has(id))) {
        void client.invalidateQueries({ queryKey: ["tasks", type, "done"], exact: true }, { cancelRefetch: false });
      }
      lastRunning.current.ids.set(type, next);
    });
  }, [undone, actor, client]);
  const groups = TASK_TYPES.map(([type, label], index) => {
    const byId = new Map<string, { task: TaskInfo; fresh: boolean; updated: number }>();
    // Prefer the newer observation. On an exact tie prefer undone so a race
    // with a retry cannot mislabel an active upload as completed.
    for (const read of [done[index], undone[index]]) for (const task of read.data ?? []) {
      const previous = byId.get(task.id);
      if (!previous || read.dataUpdatedAt >= previous.updated) byId.set(task.id, { task, fresh: read.isSuccess && !readFailed(read), updated: read.dataUpdatedAt });
    }
    const rows = [...byId.values()];
    return { type, label, list: rows.map(row => row.task), rows };
  }).filter(group => group.list.length);
  const queries = [...undone, ...done];
  const problems = TASK_TYPES.flatMap(([, label], index) => readFailed(undone[index]) || readFailed(done[index]) ? [label] : []);
  const typeReads = new Map(TASK_TYPES.map(([type], index) => {
    const reads = [undone[index], done[index]];
    return [type, {
      pending: reads.some(read => read.isPending || read.isFetching),
      failed: reads.some(readFailed),
    }] as const;
  }));
  const anyPending = queries.some(result => result.isPending);
  const successGroups = groups.filter(group => group.rows.some(row => row.fresh && row.task.state === 2));
  return {
    pending: queries.every(result => result.isPending),
    anyPending,
    problems,
    verified: !anyPending && problems.length === 0,
    groups,
    typeReads,
    refreshType,
    running,
    canClearSuccess: !!actor && successGroups.length > 0,
    clearing,
    recovering: queries.some(result => result.isFetching && readFailed(result)),
    refresh: () => client.invalidateQueries({ queryKey: ["tasks"] }),
    clearSuccessRecords: async () => {
      if (!actor || actor !== directorySelectionActor() || clearingScopes.has(actor) || !successGroups.length) return;
      markClearing(actor, true);
      try {
        const report = await clearSuccessfulGroups(successGroups.map(group => group.type), tasks.clearSucceeded, type => {
          if (actor !== directorySelectionActor()) return Promise.resolve();
          return client.invalidateQueries({ queryKey: ["tasks", type] }, { cancelRefetch: true, throwOnError: true });
        });
        if (actor !== directorySelectionActor()) return;
        const labels = (types: readonly TaskType[]) => types.map(type => TASK_TYPES.find(([value]) => value === type)?.[1] ?? type).join("、");
        const detail = [
          report.confirmed.length ? `已确认：${labels(report.confirmed)}` : "",
          report.unconfirmed.length ? `未确认：${labels(report.unconfirmed)}` : "",
          report.notRefreshed.length ? `列表刷新失败：${labels(report.notRefreshed)}` : "",
          "未清理失败记录",
        ].filter(Boolean).join("；");
        useToasts.getState().push({
          tone: report.unconfirmed.length ? (report.confirmed.length ? "info" : "error") : "success",
          title: report.unconfirmed.length ? (report.confirmed.length ? "部分清理未确认" : "清理结果未确认") : "已清理成功记录",
          detail,
        }, 12000);
      } finally { markClearing(actor, false); }
    },
  };
}

function since(start: string | null): number {
  const at = start ? Date.parse(start) : NaN;
  return Number.isFinite(at) && at > 0 ? (Date.now() - at) / 1000 : 0;
}

export function taskStatus(type: TaskType, task: TaskInfo) {
  const directory = directoryCopyStatus(type, task.status, task.state);
  const failed = task.state === 7 || (type !== "upload" && task.state >= 5 && !!task.error);
  const done = task.state === 2 && (!directory || directory.kind === "complete");
  const live = RUNNING.has(task.state) && !failed;
  return { directory, failed, done, live };
}

export function TaskRow({ type, task, fresh, onChange, focused, rowRef }: {
  type: TaskType; task: TaskInfo; fresh: boolean; onChange?: () => Promise<unknown>; focused?: boolean; rowRef?: Ref<HTMLLIElement>;
}) {
  const { directory, failed, done, live } = taskStatus(type, task);
  const progress = Math.max(0, Math.min(100, task.progress || 0));
  const bytes = task.total_bytes ? task.total_bytes * progress / 100 : 0;
  // Speed from the last two looks at this task, smoothed.
  const sample = useRef<{ bytes: number; at: number; rate: number }>({ bytes, at: Date.now(), rate: 0 });
  const [rate, setRate] = useState(0);
  useEffect(() => {
    const s = sample.current;
    const now = Date.now();
    const dt = (now - s.at) / 1000;
    if (dt > 0.5 && bytes >= s.bytes) {
      const next = s.rate ? s.rate * 0.5 + ((bytes - s.bytes) / dt) * 0.5 : (bytes - s.bytes) / dt;
      sample.current = { bytes, at: now, rate: next };
      setRate(next);
    }
  }, [bytes]);
  const [busy, setBusy] = useState(false);
  const pendingAction = useRef(false);
  const act = (fn: () => Promise<unknown>) => () => {
    if (focused || !fresh || (type === "upload" && pendingAction.current)) return;
    pendingAction.current = true;
    setBusy(true);
    void fn().then(onChange).catch(error => toast.error("操作失败", error)).finally(() => { pendingAction.current = false; setBusy(false); });
  };
  const elapsed = since(task.start_time);
  const detail = directory?.text ?? (live
    ? [
        `${Math.floor(progress)}%`,
        task.total_bytes ? `${formatBytes(bytes)} / ${formatBytes(task.total_bytes)}` : "",
        rate > 1024 ? formatRate(rate) : "",
        elapsed > 1 ? `已用 ${formatDuration(elapsed)}` : "",
      ].filter(Boolean).join("，")
    : [STATE_LABEL[task.state] ?? String(task.state), task.total_bytes ? formatBytes(task.total_bytes) : "", task.end_time ? formatDate(task.end_time) : ""].filter(Boolean).join("，"));
  return (
    <motion.li layout ref={rowRef} tabIndex={focused ? -1 : undefined}
      data-transfer-task-type={focused ? type : undefined} data-transfer-task-id={focused ? task.id : undefined}
      className={`rounded-xl px-2 py-2.5 ${focused ? "bg-accent-soft ring-1 ring-inset ring-accent/50" : ""}`}
      initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, x: 40, transition: { duration: 0.2 } }} transition={spring.snappy}>
      <div className="flex items-start gap-2.5">
        <span className="mt-[5px] grid size-2.5 shrink-0 place-items-center" aria-hidden>
          {live ? <span className="relative flex size-2"><span className="absolute inset-0 animate-ping rounded-full bg-accent opacity-60" /><span className="relative size-2 rounded-full bg-accent" /></span>
            : done ? <CheckCircleIcon size={12} weight="fill" className="text-accent-text" />
            : failed ? <WarningCircleIcon size={12} weight="fill" className="text-danger" />
            : <span className="size-2 rounded-full bg-faint" />}
        </span>
        <div className="min-w-0 flex-1">
          <p className="break-all text-[13px] leading-snug">{taskName(task.name)}</p>
          {focused && <p className="mt-0.5 break-all text-[11.5px] text-muted">任务编号：{task.id}</p>}
          <p className={`mt-0.5 text-[12px] tabular ${failed ? "text-danger" : live ? "text-ink/80" : "text-muted"}`}>
            {live && task.state !== 1 ? `${STATE_LABEL[task.state]}，` : ""}{detail}{task.error ? <span title={task.error}>：{reason(task.error)}</span> : ""}
          </p>
          {!fresh && <p className="mt-0.5 text-[11.5px] text-faint">上次读到的状态</p>}
          {live && task.status && !directory && <p className="mt-0.5 truncate text-[11.5px] text-faint" title={task.status}>{task.status}</p>}
          {live && !directory && <div className="mt-1.5"><Bar value={progress / 100} tone={task.state === 1 ? "accent" : "muted"} /></div>}
        </div>
        {!focused && live && (type !== "upload" || task.state !== 3) && <button className="icon-btn size-7" disabled={!fresh || (type === "upload" && busy)} onClick={act(() => tasks.cancel(type, task.id))} aria-label="取消" title="取消"><XIcon size={14} /></button>}
        {!focused && failed && directory?.kind !== "stopped" && <button className="icon-btn size-7" disabled={!fresh || (type === "upload" && busy)} onClick={act(() => tasks.retry(type, task.id))} aria-label="重试" title="重试"><ArrowClockwiseIcon size={14} /></button>}
        {!focused && !live && (type !== "upload" || isTerminalUploadTask(task.state)) && <button className="icon-btn size-7" disabled={!fresh || (type === "upload" && busy)} onClick={act(() => tasks.remove(type, task.id))} aria-label="删除" title="删除"><TrashIcon size={14} /></button>}
      </div>
    </motion.li>
  );
}

type TasksState = ReturnType<typeof useServerTasks>;

/** The list; given the panel's state, or polling on its own (管理 › 任务). */
export function ServerTasks({ state }: { state?: TasksState }) {
  return state ? <TaskList state={state} /> : <OwnTaskList />;
}

function OwnTaskList() {
  return <TaskList state={useServerTasks()} />;
}

/** Downloads 找资源 made, as the server's organizer left them: organized, or waiting for a person. */
export function AutoOrganized() {
  const me = useSession(state => state.me);
  const recent = useQuery({ queryKey: ["organize-recent"], queryFn: organize.recent, retry: false,
    refetchInterval: q => (q.state.data?.active.length ? 3000 : 15_000) });
  const items = recent.data?.items ?? [];
  const active = recent.data?.active ?? [];
  const removed = recent.data?.removed ?? [];
  if (!items.length && !active.length && !removed.length) return null;
  const open = (path: string): void => { useUi.getState().setTasks(false); navigate(encodePath(path)); };
  // 115 refuses a link it already has a record of ("任务已存在"): clearing the
  // finished and failed records lets a re-download run.
  const clean = async (): Promise<void> => {
    try {
      const out = await offlineClean(false);
      toast.success("已清理云下载记录", out.removed ? `${out.removed} 条（文件没动）` : "没有要清理的记录");
    } catch (error) {
      toast.error("没有清理成功", error);
    }
  };
  return (
    <section>
      <div className="flex items-center justify-between px-2 pb-1">
        <h3 className="text-[12px] font-medium text-muted">自动整理</h3>
        {me && isAdmin(me) && (
          <button className="rounded-lg px-2 py-1 text-[12px] text-muted transition-colors hover:bg-[var(--hover)] hover:text-ink"
            onClick={() => void clean()}>清理云下载记录</button>
        )}
      </div>
      <ul>
        {active.map(item => (
          <li key={`now-${item.path}`}>
            <button className="flex w-full min-w-0 items-center gap-3 rounded-xl px-2 py-2 text-left transition-colors hover:bg-[var(--hover)]" onClick={() => open(item.path)}>
              <CircleNotchIcon size={18} weight="bold" className="spin shrink-0 text-accent-text" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13.5px]">{item.path.slice(item.path.lastIndexOf("/") + 1)}</span>
                <span className="block text-[12px] text-faint">{item.state === "downloading" ? "下载中，完成后马上自动整理" : item.state === "waiting" ? "下载完了，等文件到齐" : "正在自动整理"}</span>
              </span>
            </button>
          </li>
        ))}
        {items.map(item => (
          <li key={item.path} className="flex items-center gap-1">
            <button className="flex min-w-0 flex-1 items-center gap-3 rounded-xl px-2 py-2 text-left transition-colors hover:bg-[var(--hover)]" onClick={() => open(item.path)}>
              {item.done ? <CheckCircleIcon size={18} weight="fill" className="shrink-0 text-accent-text" /> : <WarningCircleIcon size={18} weight="fill" className="shrink-0 text-muted" />}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13.5px]">{item.path.slice(item.path.lastIndexOf("/") + 1)}</span>
                <span className="block text-[12px] text-faint">
                  {item.done ? "已整理好" : needText(item)} · {formatDate(item.at)}
                </span>
              </span>
            </button>
            {item.done && item.batch && (
              <button className="h-8 shrink-0 rounded-lg px-2.5 text-[12.5px] text-muted transition-colors hover:bg-[var(--hover)] hover:text-ink"
                onClick={() => void undoRun(item.batch as string).then(() => recent.refetch())}>撤销</button>
            )}
          </li>
        ))}
      </ul>
      {removed.length > 0 && (
        <details className="mt-1 px-2">
          <summary className="cursor-pointer py-1.5 text-[12.5px] text-muted hover:text-ink">历史自动清理记录 {removed.length} 个（能否恢复取决于存储的回收站或备份）</summary>
          <ul className="pb-2">
            {removed.map(file => (
              <li key={file.path + file.at} className="flex items-center gap-2 py-1 text-[12px]">
                <TrashIcon size={13} className="shrink-0 text-faint" />
                <span className="min-w-0 flex-1 truncate" title={file.path}>{file.path.slice(file.path.lastIndexOf("/") + 1)}</span>
                <span className="shrink-0 text-faint tabular">{formatDate(file.at)}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function TaskList({ state }: { state: TasksState }) {
  const { pending, anyPending, problems, verified, groups, refresh, recovering } = state;
  if (pending && !problems.length) return <div className="space-y-2 p-2">{[0, 1, 2].map(i => <div key={i} className="skeleton h-12 rounded-xl" />)}</div>;
  return (
    <div className="space-y-4">
      <AutoOrganized />
      {problems.length > 0 && <div role="status" className="flex items-center justify-between gap-2 rounded-lg bg-surface px-3 py-2 text-[13px]">
        <span>{groups.some(group => group.rows.some(row => !row.fresh)) ? "部分服务器任务刷新失败，保留上次记录"
          : groups.length ? "部分服务器任务未能读取" : "未能读取服务器任务"}：{problems.join("、")}{recovering ? "。正在等待自动重读。" : ""}</span>
        <button type="button" className="btn btn-line shrink-0 px-2" onClick={() => void refresh()}>重读任务</button>
      </div>}
      {anyPending && !groups.length && !problems.length && <p role="status" className="px-3 py-8 text-center text-muted">正在读取服务器任务…</p>}
      {verified && !groups.length && <p className="px-3 py-10 text-center text-muted">没有服务器任务。离线下载、复制、解压都会出现在这里。</p>}
      {groups.map(group => (
        <section key={group.type}>
          <h3 className="px-2 pb-1 text-[12px] font-medium text-muted">{group.label}</h3>
          <ul><AnimatePresence initial={false}>{group.rows.map(({ task, fresh }) => <TaskRow key={task.id} type={group.type} task={task} fresh={fresh} onChange={refresh} />)}</AnimatePresence></ul>
        </section>
      ))}
    </div>
  );
}

function FocusedTaskList({ target, state, onShowAll }: { target: TransferTaskLink; state: TasksState; onShowAll: () => void }) {
  const refreshType = state.refreshType;
  const [checked, setChecked] = useState<TransferTaskLink | null>(null);
  useEffect(() => {
    let current = true;
    void refreshType(target.type).finally(() => { if (current) setChecked(target); });
    return () => { current = false; };
  }, [target, refreshType]);
  const matches = matchingTransferTasks(target, state.groups);
  const read = state.typeReads.get(target.type);
  const lookup = transferTaskLookupState({
    failed: checked === target && !!read?.failed,
    pending: checked !== target || (!!read?.pending && matches.length < target.ids.length),
  }, matches.length, target.ids.length);
  const firstRow = useRef<HTMLLIElement>(null);
  const focused = useRef<TransferTaskLink | null>(null);
  const firstId = matches[0]?.task.id;
  useEffect(() => {
    const row = firstRow.current;
    if (!row || !firstId || focused.current === target) return;
    focused.current = target;
    const scroller = row.closest<HTMLElement>("[data-transfer-scroll]");
    if (scroller) {
      const item = row.getBoundingClientRect();
      const viewport = scroller.getBoundingClientRect();
      if (item.top < viewport.top || item.bottom > viewport.bottom) {
        scroller.scrollTop += item.top - viewport.top - 8;
      }
    }
    row.focus({ preventScroll: true });
  }, [target, firstId]);

  const messages = {
    loading: matches.length ? "正在核对指定任务，暂显示已有记录。" : "正在读取指定任务…",
    failed: matches.length ? "未能刷新指定任务，显示已有记录。" : "未能读取指定任务，暂不能判断它们是否仍在列表中。",
    missing: "未找到指定任务。任务可能已清理或不再可见，这不代表操作完成。",
    partial: `只找到 ${matches.length} / ${target.ids.length} 个指定任务。其余可能已清理或不再可见。`,
    matched: `找到 ${matches.length} 个回执关联任务。`,
  } as const;
  return <section aria-label="回执关联的任务" className="space-y-2 px-1 pb-1">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-[13px] font-medium">{target.type === "copy" ? "这次复制的任务" : "这次移动的任务"}</h3>
      <button type="button" className="btn btn-ghost px-2 text-[12px]" onClick={onShowAll}>查看全部任务</button>
    </div>
    <p role="status" className="text-[13px] text-muted">{messages[lookup]}</p>
    <p className="text-[12px] text-muted">这里只显示回执关联的任务，不代表目录的子任务全部完成，也不代表目标内容已经核对。</p>
    {lookup !== "matched" && lookup !== "loading" &&
      <button type="button" className="btn btn-line px-2 text-[12px]" disabled={read?.pending} onClick={() => void refreshType(target.type)}>重读指定任务</button>}
    {matches.length > 0 && <ul className="space-y-2">
      {matches.map(({ task, fresh }, index) => <TaskRow key={task.id} type={target.type} task={task} fresh={fresh} focused rowRef={index === 0 ? firstRow : undefined} />)}
    </ul>}
  </section>;
}

function ClearButton({ onClick, busy }: { onClick: () => void; busy?: boolean }) {
  return <button type="button" disabled={busy}
    className="h-8 shrink-0 rounded-lg px-2 text-[12px] text-muted transition-colors hover:bg-[var(--hover)] hover:text-ink disabled:opacity-50"
    onClick={onClick}>{busy ? "正在清理…" : "清除成功记录"}</button>;
}

function ReceiptHistory() {
  useSyncExternalStore(subscribeReceiptHistory, receiptHistoryRevision, () => 0);
  useProfiles(state => state.ownerHasPin);
  useProfiles(state => state.items);
  const [, tick] = useState(0);
  const actor = transferReceiptScope();
  const receipts = readReceiptHistory(actor);
  const expiry = receipts.length ? receipts[receipts.length - 1].at + RECEIPT_TTL_MS : undefined;
  useEffect(() => {
    if (expiry === undefined) return;
    const timer = window.setTimeout(() => tick(version => version + 1), Math.max(1, expiry - Date.now() + 1));
    return () => window.clearTimeout(timer);
  }, [expiry]);
  if (!receipts.length) return null;
  const labels: Record<TransferStatus, string> = { ...transferStatusLabels, completed: "提交时已完成", queued: "提交时排队" };
  return <section aria-label="近期提交回执" className="mb-3 space-y-2 rounded-xl bg-surface p-2.5">
    <div className="flex items-center justify-between gap-2">
      <h3 className="text-[13px] font-medium">近期提交回执</h3>
      <button type="button" className="btn btn-ghost h-7 px-2 text-[12px]" onClick={() => {
        if (actor && actor === transferReceiptScope()) clearReceiptHistory(actor);
      }}>清除本地回执</button>
    </div>
    <p className="text-[12px] text-muted">本标签页保留 24 小时，只记录提交时的计数，不代表任务现在的状态。</p>
    <ul className="space-y-2">
      {receipts.map((entry, index) => (
        <li key={`${entry.at}:${index}`} className="rounded-lg bg-bg px-2 py-1.5 text-[12px]">
          <p className="font-medium">{entry.mode === "copy" ? "复制" : "移动"} {entry.total} 项 <time className="text-muted" dateTime={new Date(entry.at).toISOString()}>{formatDate(new Date(entry.at).toISOString())}</time></p>
          <p className="text-muted">{entry.outcome === "receipt" ? (Object.keys(labels) as TransferStatus[]).flatMap(status => {
            const count = entry.counts?.[status];
            return count ? [`${count} 项${labels[status]}`] : [];
          }).join("；") : entry.outcome === "rejected" ? "提交时被拒绝，未开始处理" : "提交时未收到可核对的逐项结果"}</p>
        </li>
      ))}
    </ul>
  </section>;
}

/**
 * Uploads left unfinished (the browser was closed, the network dropped): the
 * chunks already sent wait on the server. Picking the same file again sends
 * only what is missing.
 */
function StagedUploads({ list, liveTasks, onTasks }: { list: StagedSnapshot[]; liveTasks: ReadonlyMap<string, UploadTask>; onTasks: () => void }) {
  const resume = useUploads(state => state.resume);
  const discard = useUploads(state => state.discard);
  const loadStaged = useUploads(state => state.loadResumable);
  const stagedRead = useUploads(state => state.stagedRead);
  const discarding = useUploads(state => state.discarding);
  const discardErrors = useUploads(state => state.discardErrors);
  const [confirmation, setConfirmation] = useState<StagedSnapshot | null>(null);
  const submitted = useRef(false);
  const pick = (item: StagedSnapshot): void => {
    const input = document.createElement("input");
    input.type = "file";
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) return;
      const result = resume(item, file);
      if (result === "started") toast.info("接着传", `${item.name}，只补传服务器缺的部分`);
      else if (result === "mismatch") toast.error("不是同一个文件", `要选「${item.name}」，${formatBytes(item.size)}`);
      else toast.error("暂存上传当前不能续传", "请重读暂存记录或查看服务器任务。");
    };
    input.click();
  };
  const row = (item: StagedSnapshot) => {
    const fraction = item.size ? item.received_bytes / item.size : 0;
    const task = item.task?.id ? liveTasks.get(item.task.id) ?? item.task : undefined;
    const busy = discarding.has(item.upload_id);
    const allowed = stagedRead === "ready" && !busy;
    const canDiscard = allowed && (!task || (isTerminalUploadTask(task.state) && task.state !== 2));
    return (
      <li key={item.upload_id} className="flex items-center gap-3 rounded-xl px-2 py-2.5">
        <span className="relative grid size-9 shrink-0 place-items-center rounded-lg bg-accent-soft text-accent-text"><PauseIcon size={16} weight="fill" /></span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-medium" title={item.path}>{item.name}</p>
          {task ? <p className="text-[12px] text-muted">{uploadTaskLabel(task)}</p> : <>
            <p className="text-[12px] text-muted tabular">{formatBytes(item.received_bytes)} / {formatBytes(item.size)}，{formatDate(item.updated)}</p>
            <div className="mt-1.5"><Bar value={fraction} /></div>
          </>}
          {discardErrors[item.upload_id] && <div className="mt-1 text-[12px] text-danger">
            <p role="status">{discardErrors[item.upload_id]}</p>
            <button type="button" onClick={() => void loadStaged()} className="rounded-lg px-1 text-ink underline">刷新核对</button>
          </div>}
        </div>
        {task ? <button type="button" className="btn btn-ghost shrink-0 px-2 text-[12px]" onClick={onTasks}>查看任务</button>
          : <button type="button" className="btn btn-primary h-8 shrink-0 px-3 text-[12.5px]" disabled={!allowed} onClick={() => pick(item)}><PlayIcon size={13} weight="fill" />继续</button>}
        {(!task || task.state === 7 || task.state === 4) && <button type="button" className="icon-btn size-8 shrink-0" disabled={!canDiscard} aria-label="放弃" title="放弃，删掉已传的部分"
          onClick={() => { submitted.current = false; setConfirmation(item); }}><XIcon size={14} /></button>}
      </li>
    );
  };
  const unfinished = list.filter(item => !item.task?.id);
  const handedOff = list.filter(item => !!item.task?.id);
  return <>
    {handedOff.length > 0 && <section className="mb-2">
      <h3 className="px-2 pb-1 pt-1.5 text-[12px] font-medium text-muted">已交给服务器的上传</h3>
      <ul>{handedOff.map(row)}</ul>
    </section>}
    {unfinished.length > 0 && <section className="mb-2">
      <h3 className="px-2 pb-1 pt-1.5 text-[12px] font-medium text-muted">没传完的</h3>
      <ul>
        {unfinished.map(row)}
      </ul>
      <p className="px-2 pb-2 text-[11.5px] text-faint">已传的部分在服务器上保留 3 天，选同一个文件就从断开处接着传。</p>
    </section>}
    <Sheet open={!!confirmation} onClose={() => { if (!submitted.current) setConfirmation(null); }} title="放弃这次上传？"
      footer={<><button type="button" className="btn btn-ghost" autoFocus disabled={!!confirmation && discarding.has(confirmation.upload_id)}
        onClick={() => setConfirmation(null)}>取消</button>
        <button type="button" className="btn btn-danger" disabled={!!confirmation && discarding.has(confirmation.upload_id)}
          onClick={async () => {
            if (!confirmation || submitted.current) return;
            submitted.current = true;
            if (!await discard(confirmation.upload_id)) toast.error("未能放弃上传", "已保留记录，请刷新核对。");
            setConfirmation(null);
          }}>确认放弃</button></>}>
      <p className="break-all text-[13px]">将删除服务器上「{confirmation?.name}」已经收到的部分，之后不能接着传。</p>
    </Sheet>
  </>;
}

export function Transfers() {
  const open = useUi(state => state.uploads);
  const mobile = useIsMobile();
  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.aside
          key="transfers"
          className="glass fixed z-40 flex flex-col overflow-hidden hairline max-sm:inset-x-2 max-sm:bottom-[calc(env(safe-area-inset-bottom)+5.25rem)] max-sm:max-h-[60dvh] sm:bottom-24 sm:right-6 sm:max-h-[min(560px,70dvh)] sm:w-[380px]"
          style={{ borderRadius: 20, boxShadow: "var(--shadow-float)", transformOrigin: mobile ? "50% 100%" : "80% 100%" }}
          initial={{ opacity: 0, scale: 0.9, y: 24 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.94, y: 16, transition: { duration: 0.16 } }}
          transition={spring.sheet}
        >
          <Panel />
        </motion.aside>
      )}
    </AnimatePresence>,
    document.body,
  );
}

/** The open panel: server tasks poll only while it is open, once for the tab count, the clear button and the list. */
function Panel() {
  const setOpen = useUi(state => state.setUploads);
  const request = useUi(state => state.transferTaskTarget);
  // Subscribe to account/profile changes even when the panel is already open.
  useSession(state => state.me);
  useSession(state => state.status);
  useProfiles(state => state.activeId);
  useProfiles(state => state.activeLocked);
  useProfiles(state => state.loaded);
  useProfiles(state => state.loadFailed);
  const target = request?.actor === directorySelectionActor() ? request : null;
  const jobs = useUploads(state => state.jobs);
  const staged = useUploads(state => state.resumable);
  const stagedRead = useUploads(state => state.stagedRead);
  const stagedError = useUploads(state => state.stagedError);
  const loadStaged = useUploads(state => state.loadResumable);
  const clearFinished = useUploads(state => state.clearFinished);
  const server = useServerTasks();
  const [tab, setTab] = useState<"local" | "server">(() => !jobs.length && !staged.length ? "server" : "local");
  const shownTab = target ? "server" : tab;
  const rows = localUploadRows(jobs, staged);
  const uploads = server.groups.find(group => group.type === "upload")?.rows ?? [];
  const live = new Map(uploads.filter(row => row.fresh).map(row => [row.task.id, row.task]));
  useEffect(() => { void loadStaged(); }, [loadStaged]);
  useEffect(() => { useUploads.getState().syncServerTasks([...live.values()]); }, [uploads]);
  const showTasks = () => setTab("server");
  const showAllTasks = () => {
    setTab("server");
    useUi.getState().clearTransferTaskTarget();
  };
  return (
    <>
      <header className="flex items-center gap-1 border-b border-line p-2">
        {(["local", "server"] as const).map(key => (
          <button key={key} type="button" aria-pressed={shownTab === key} className={`relative h-8 rounded-lg px-3 text-[13px] font-medium ${shownTab === key ? "text-ink" : "text-muted"}`}
            onClick={() => {
              if (key === "local") useUi.getState().clearTransferTaskTarget();
              setTab(key);
            }}>
            {shownTab === key && <motion.span layoutId="transfer-tab" className="absolute inset-0 rounded-lg bg-[var(--hover)]" transition={spring.snappy} />}
            <span className="relative">
              {key === "local"
                ? `上传${rows.jobs.length + rows.staged.length ? ` ${rows.jobs.length + rows.staged.length}` : ""}`
                : <>服务器任务{server.running ? <span className="ml-1 text-accent-text tabular">{server.running}</span> : null}</>}
            </span>
          </button>
        ))}
        <span className="flex-1" />
        {shownTab === "local" && jobs.some(job => job.state === "done") && <ClearButton onClick={clearFinished} />}
        {shownTab === "server" && !target && (server.canClearSuccess || server.clearing) &&
          <ClearButton busy={server.clearing} onClick={() => void server.clearSuccessRecords()} />}
        <button className="icon-btn size-8" onClick={() => setOpen(false)} aria-label="关闭"><XIcon size={15} /></button>
      </header>
      <div data-transfer-scroll className="min-h-0 flex-1 overflow-y-auto p-2">
        {shownTab === "local" ? (
          <>
            {stagedRead === "error" && <div role="status" className="flex items-center justify-between gap-2 rounded-lg bg-surface px-3 py-2 text-[13px]">
              <span title={stagedError}>{staged.length ? "暂存上传刷新失败，显示上次记录" : "未能读取暂存上传"}</span>
              <button type="button" className="btn btn-line shrink-0 px-2" onClick={() => void loadStaged()}>重读暂存记录</button>
            </div>}
            <StagedUploads list={rows.staged} liveTasks={live} onTasks={showTasks} />
            {rows.jobs.length ? <ul><AnimatePresence initial={false}>{rows.jobs.map(job => <JobRow key={job.id} job={job} observed={!!job.task && live.has(job.task.id)} onTasks={showTasks} />)}</AnimatePresence></ul>
              : !rows.staged.length && (stagedRead === "ready" ? <p className="px-3 py-10 text-center text-muted">没有本地上传或暂存记录。</p>
                : stagedRead !== "error" && <p role="status" className="px-3 py-10 text-center text-muted">正在读取暂存上传…</p>)}
          </>
        ) : target ? <FocusedTaskList target={target} state={server} onShowAll={showAllTasks} /> : <>
          <ReceiptHistory />
          <ServerTasks state={server} />
        </>}
      </div>
    </>
  );
}
