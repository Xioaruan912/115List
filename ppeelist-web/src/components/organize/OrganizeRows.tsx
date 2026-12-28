import { useEffect, useState } from "react";
import { motion } from "motion/react";
import { CaretDownIcon, CheckCircleIcon, CheckIcon, CircleNotchIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { organize, needText, type AutoNote, type AutoState } from "../../api/organize";
import { basename } from "../../lib/path";
import { formatBytes, formatDate } from "../../lib/format";
import { spring } from "../../lib/motion";
import { toast } from "../../stores/toast";
import { useUi } from "../../stores/ui";

const labels: Record<AutoState, string> = {
  queued: "排队中",
  waiting: "等待文件",
  downloading: "下载中",
  identifying: "识别中",
  organizing: "整理中",
  verifying: "校验中",
};
type Props = {
  items: AutoNote[];
  active: { path: string; state: AutoState }[];
  center: boolean;
  canEdit: boolean;
  open: (path: string) => void;
  refresh: () => Promise<unknown>;
  undo: (id: string) => Promise<void>;
};

export function OrganizeRows({ items, active, center, canEdit, open, refresh, undo }: Props) {
  const [mode, setMode] = useState(() => {
    if (center && typeof window !== "undefined" && new URLSearchParams(window.location.search).get("tab") === "review") {
      return "待处理";
    }
    return "全部";
  });
  useEffect(() => {
    if (center && typeof window !== "undefined" && new URLSearchParams(window.location.search).get("tab") === "review") {
      document.getElementById("auto-organize-section")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [center]);
  const [expanded, setExpanded] = useState("");
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const current = new Set(active.map((a) => a.path));
  const history = items.filter((n) => !current.has(n.path));
  const issues = history.filter((n) => !n.done);
  const paths = picked.filter((p) => issues.some((n) => n.path === p));
  const filters = [
    ["全部", history.length + active.length],
    ["进行中", active.length],
    ["待处理", issues.length],
    ["已完成", history.length - issues.length],
  ] as const;
  const rows = history.filter((n) => mode === "全部" || mode === (n.done ? "已完成" : "待处理"));
  const jobs = mode === "全部" || mode === "进行中" ? active : [];
  const batch = canEdit && mode === "待处理";
  function review(targets: string[]) {
    useUi.getState().setTasks(false);
    useUi.getState().openDialog({ kind: "tmdb-rename", targets: targets.map((path) => ({ path })) });
  }
  async function retry(targets: string[]) {
    if (!targets.length || busy) return;
    setBusy(true);
    try {
      await organize.mark(targets, true);
      setPicked([]);
      await refresh();
      toast.success("已重新排队", targets.length + " 项");
    } catch (error) {
      toast.error("重新排队失败", error);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="min-w-0">
      {center && (
        <div className="flex flex-wrap items-center gap-1 rounded-[14px] bg-surface p-1 hairline" role="group" aria-label="整理状态">
          {filters.map(([label, count]) => {
            const activeTab = label === mode;
            return (
              <button
                type="button"
                key={label}
                aria-pressed={activeTab}
                className={`relative min-h-10 rounded-[10px] px-3 text-sm transition-colors ${activeTab ? "font-semibold text-ink" : "text-muted hover:text-ink"}`}
                onClick={() => {
                  setMode(label);
                  setExpanded("");
                }}
              >
                {activeTab && (
                  <motion.span
                    layoutId="organize-filter-pill"
                    className="absolute inset-0 rounded-[10px] bg-raised hairline"
                    transition={spring.snappy}
                  />
                )}
                <span className="relative z-10 inline-flex items-center gap-1.5">
                  {label} <span className="tabular text-muted">{count}</span>
                </span>
              </button>
            );
          })}
        </div>
      )}
      {batch && issues.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 py-2.5">
          <button
            type="button"
            className="min-h-10 rounded-[10px] px-3 text-sm text-muted hover:bg-[var(--hover)] hover:text-ink"
            onClick={() => setPicked(paths.length === issues.length ? [] : issues.map((n) => n.path))}
          >
            {paths.length === issues.length ? "取消全选" : "全选"}
          </button>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" disabled={busy || !paths.length} className="btn btn-line min-h-10 px-3.5 text-[13px]" onClick={() => review(paths)}>
              检查方案
            </button>
            <button
              type="button"
              disabled={busy || !paths.length}
              className="btn btn-primary min-h-10 px-3.5 text-[13px]"
              onClick={() => void retry(paths)}
            >
              重新整理{paths.length ? " (" + paths.length + ")" : ""}
            </button>
          </div>
        </div>
      )}
      <span className="sr-only" role="status" aria-atomic="true">
        {jobs.length + rows.length} 条整理任务，{issues.length} 条待处理
      </span>
      {!jobs.length && !rows.length && <p className="py-6 text-center text-sm text-muted">当前分类暂无任务</p>}
      <ul className="divide-y divide-line">
        {jobs.map((j) => (
          <li key={j.path}>
            <button
              type="button"
              className="flex min-h-14 w-full items-center gap-3 rounded-xl px-2 text-left text-sm hover:bg-[var(--hover)]"
              onClick={() => open(j.path)}
            >
              <CircleNotchIcon size={18} className="spin shrink-0 text-accent-text" />
              <span className="min-w-0 flex-1 truncate">{basename(j.path)}</span>
              <span className="shrink-0 text-muted">{labels[j.state]}</span>
            </button>
          </li>
        ))}
        {rows.slice(0, center ? rows.length : 20).map((n) => {
          const name = basename(n.path),
            r = n.report,
            shown = expanded === n.path,
            retryLabel = !n.done && n.retry_at ? formatDate(n.retry_at) : "";
          const isChecked = paths.includes(n.path);
          const Icon = n.done ? CheckCircleIcon : WarningCircleIcon;
          return (
            <li key={n.path}>
              <div className="flex min-w-0 items-center gap-1">
                {batch && (
                  <label className="group grid min-h-11 min-w-11 shrink-0 cursor-pointer place-items-center rounded-lg hover:bg-[var(--hover)]">
                    <input
                      type="checkbox"
                      className="peer sr-only"
                      aria-label={"选择" + name}
                      checked={isChecked}
                      onChange={(e) =>
                        setPicked(e.target.checked ? [...paths, n.path] : paths.filter((p) => p !== n.path))
                      }
                    />
                    <span className={`grid size-5 place-items-center rounded-[6px] transition-colors peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent ${isChecked ? "bg-accent text-accent-ink" : "border border-line-strong bg-transparent"}`}>
                      {isChecked && <CheckIcon size={13} weight="bold" />}
                    </span>
                  </label>
                )}
                <button
                  type="button"
                  className="flex min-w-0 flex-1 items-center gap-3 rounded-xl px-2 py-3 text-left hover:bg-[var(--hover)]"
                  aria-expanded={shown}
                  onClick={() => setExpanded(shown ? "" : n.path)}
                >
                  <Icon
                    size={19}
                    weight="fill"
                    className={n.done ? "shrink-0 text-accent-text" : "shrink-0 text-danger"}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[15px] font-medium" title={name}>{name}</span>
                    <span className="mt-1 block text-sm text-muted [overflow-wrap:anywhere]">
                      {!n.done
                        ? needText(n)
                        : r
                          ? [
                              r.verified ? "已校验" : "已整理",
                              r.videos + " 个视频",
                              r.versions ? r.versions + " 个附加版本" : "",
                              r.copies ? r.copies + " 个相同副本" : "",
                              r.missing ? "已播缺 " + r.missing + " 集" : r.gaps?.length ? "集号待核对" : "",
                            ]
                              .filter(Boolean)
                              .join(" · ")
                          : "已整理"}
                    </span>
                  </span>
                  <CaretDownIcon className={`shrink-0 text-muted transition-transform duration-200 ${shown ? "rotate-180" : ""}`} />
                </button>
              </div>
              {shown && (
                <div className="space-y-2 px-3 pt-2 pb-4 sm:pl-10 text-sm text-muted [overflow-wrap:anywhere]">
                  <p>{n.path}</p>
                  <p className="tabular">
                    {formatDate(n.at)}
                    {retryLabel && " · 下次重试 " + retryLabel}
                  </p>
                  {r && (
                    <p className="tabular">
                      {formatBytes(r.bytes)} · {r.changes} 项改动 · {r.episodes} 集 · {r.sidecars} 个配套文件 ·{" "}
                      {r.extras} 个附加视频
                    </p>
                  )}
                  {!!r?.aired && <p className="tabular">TMDB 已播 {r.aired} 集 · {r.missing ? "缺 " + r.missing_labels?.join("、") + (r.missing > 20 ? " 等 " + r.missing + " 集" : "") : "已核对的集数均已入库"}</p>}
                  {!!r?.gaps?.length && <p>待核对 {r.gaps.join("、")}</p>}
                  <div className="flex flex-wrap gap-2 pt-1">
                    <button type="button" className="btn btn-line min-h-10 px-3.5 text-[13px]" onClick={() => open(n.path)}>
                      打开目录
                    </button>
                    {canEdit && !n.done && (
                      <>
                        <button
                          type="button"
                          className="btn btn-line min-h-10 px-3.5 text-[13px]"
                          disabled={busy}
                          onClick={() => void retry([n.path])}
                        >
                          重试
                        </button>
                        <button type="button" className="btn btn-line min-h-10 px-3.5 text-[13px]" onClick={() => review([n.path])}>
                          检查方案
                        </button>
                      </>
                    )}
                    {canEdit && n.batch && (
                      <button
                        type="button"
                        className="btn btn-line min-h-10 px-3.5 text-[13px]"
                        disabled={busy}
                        onClick={async () => {
                          setBusy(true);
                          try {
                            await undo(n.batch!);
                            await refresh();
                          } finally {
                            setBusy(false);
                          }
                        }}
                      >
                        撤销记录的改动
                      </button>
                    )}
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
