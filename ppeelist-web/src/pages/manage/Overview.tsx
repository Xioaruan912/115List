import { Panel } from "./Sections";
import { settingsPath } from "./Directory";
import { ArrowClockwiseIcon, ArrowUpRightIcon, ChartBarIcon, FilmSlateIcon, LockKeyIcon, SubtitlesIcon, MagnifyingGlassIcon, BroomIcon, CheckCircleIcon, CheckIcon, CloudArrowDownIcon, HardDrivesIcon, RecycleIcon, TrashIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useSession } from "../../stores/session";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion, useAnimate } from "motion/react";
import { useMemo, useState } from "react";
import { Link,useLocation } from "wouter";
import { storages, tasks, tgvio, type CacheStatus } from "../../api/admin";
import { NumberRoll } from "../../components/NumberRoll";
import { Sheet } from "../../components/Sheet";
import { formatBytes, formatDate, formatDuration } from "../../lib/format";
import { spring } from "../../lib/motion";
import type { RecycleItem } from "../../lib/types";
import { toast } from "../../stores/toast";
import { PageHeader } from "./Form";
import { ErrorState } from "../../components/ErrorState";
import { rawMessage, reason } from "../../lib/errors";

const shortcuts=[
  ["library","影视库",FilmSlateIcon],["private","扩展库",LockKeyIcon],
  ["playback","字幕与弹幕",SubtitlesIcon],["resources","资源搜索",MagnifyingGlassIcon],
] as const;

function Quota({used,total,free}:{used:number;total:number;free:number}){
  const percent=Math.min(100,Math.max(0,used/total*100));
  return <div className="manage-quota">
    <div className="flex items-center justify-between gap-3">
      <h3 className="flex items-center gap-2 font-semibold"><HardDrivesIcon size={20}/>115 网盘</h3>
      <span className="text-sm text-muted">剩余 {formatBytes(free)}</span>
    </div>
    <div className="mt-4 flex flex-wrap items-baseline gap-2 tabular">
      <strong className="text-[30px] font-semibold leading-none tracking-tight">{formatBytes(used)}</strong>
      <span className="text-muted">/ {formatBytes(total)}</span>
      <span className="ml-auto font-medium">{percent.toFixed(1)}%</span>
    </div>
    <div className="mt-4 h-2 overflow-hidden rounded-full bg-[var(--line-strong)]" role="meter" aria-label="网盘已用" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(percent)}>
      <div className="h-full rounded-full bg-accent motion-safe:transition-[width]" style={{width:percent+"%"}}/>
    </div>
  </div>;
}

function Stat({ label, value, index }: { label: string; value: React.ReactNode; index: number }) {
  return (
    <motion.div className="min-w-0 break-words pt-4" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0, transition: { ...spring.snappy, delay: 0.1 + index * 0.04 } }}>
      <p className="text-[12.5px] text-muted">{label}</p>
      <p className="mt-0.5 text-[20px] font-semibold tracking-tight tabular">{value}</p>
    </motion.div>
  );
}

function Recycle() {
  const client = useQueryClient();
  const [expanded, setExpanded] = useState(false);
  const query = useInfiniteQuery({
    queryKey: ["recycle"], enabled: expanded, initialPageParam: 0,
    queryFn: ({ pageParam }) => tgvio.recycle(pageParam, 200),
    getNextPageParam: (last, _pages, offset) =>
      last.has_more && last.items?.length ? offset + last.items.length : undefined,
    retry: false, staleTime: 60_000,
  });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirm, setConfirm] = useState<RecycleItem[] | null>(null);
  const [busy, setBusy] = useState(false);
  const items = useMemo(() => {
    const unique = new Map<string, RecycleItem>();
    for (const page of query.data?.pages ?? []) for (const item of page.items ?? []) unique.set(item.id, item);
    return [...unique.values()];
  }, [query.data]);
  const chosen = items.filter(item => selected.has(item.id));
  const bytes = (confirm ?? []).reduce((sum, item) => sum + item.size, 0);
  const toggle = (item: RecycleItem): void => {
    if (chosen.length >= 1000 && !selected.has(item.id)) { toast.info("每次最多选择 1000 项"); return; }
    const next = new Set(chosen.map(row => row.id));
    if (!next.delete(item.id)) next.add(item.id);
    setSelected(next);
  };

  return (
    <Panel title="115 回收站" icon={RecycleIcon} fold onOpenChange={setExpanded} summary={query.isError?"读取失败":query.data?items.length+" 项"+(query.hasNextPage?"以上":""):expanded?"读取中":"展开读取"}>
      <div className="py-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div>

          <p className="text-[12.5px] text-muted">{query.data ? `已加载 ${items.length} 项，${formatBytes(items.reduce((sum, item) => sum + item.size, 0))}${query.hasNextPage ? "，还有更多" : ""}` : "读取中"}</p>
        </div>
        <div className="flex gap-2">
          <button className="btn btn-line" onClick={() => setSelected(chosen.length === Math.min(items.length, 1000) ? new Set() : new Set(items.slice(0, 1000).map(item => item.id)))} disabled={!items.length}>
            {chosen.length === Math.min(items.length, 1000) && items.length ? "全不选" : items.length > 1000 ? "选择前 1000 项" : "全选已加载"}
          </button>
          <button className="btn btn-danger" disabled={!chosen.length || busy} onClick={() => setConfirm(chosen)}>
            <BroomIcon size={16} />清理{chosen.length ? ` ${chosen.length} 项` : ""}
          </button>
        </div>
      </div>
      {query.isPending && <div className="space-y-1.5">{[0, 1, 2, 3].map(i => <div key={i} className="skeleton h-11 rounded-xl" />)}</div>}
      {query.isError && <ErrorState compact error={query.error} title="回收站暂时打不开" onRetry={() => query.isFetchNextPageError ? query.fetchNextPage() : query.refetch()} />}
      {query.data && !items.length && <p className="py-6 text-muted">回收站是空的。</p>}
      <ul onScroll={({ currentTarget: el }) => {
        if (query.hasNextPage && !query.isFetching && !query.isError && el.scrollHeight - el.scrollTop - el.clientHeight < 120)
          void query.fetchNextPage();
      }} className="max-h-[420px] overflow-y-auto rounded-[var(--radius-tile)] hairline">
        <AnimatePresence initial={false}>
          {items.map((item, index) => {
            const on = selected.has(item.id);
            return (
              <motion.li key={item.id} layout exit={{ opacity: 0, x: 60, transition: { duration: 0.2 } }}>
                <button className={`flex w-full items-center gap-3 border-b border-line px-3 py-2.5 text-left last:border-0 ${on ? "bg-accent-soft" : "hover:bg-[var(--hover)]"} ${index < 30 ? "enter" : ""}`}
                  style={{ "--i": index } as React.CSSProperties} onClick={() => toggle(item)}>
                  <span className={`grid size-5 shrink-0 place-items-center rounded-md transition-colors ${on ? "bg-accent text-accent-ink" : "hairline"}`}>{on && <CheckIcon size={12} weight="bold" />}</span>
                  <span className="min-w-0 flex-1 truncate text-[13.5px]">{item.name}</span>
                  <span className="shrink-0 text-sm text-muted tabular">{formatBytes(item.size)}</span>
                  <span className="hidden w-28 shrink-0 text-right text-[12px] text-faint tabular sm:block">{formatDate(item.deleted_at * 1000)}</span>
                </button>
              </motion.li>
            );
          })}
        </AnimatePresence>
      </ul>
      <AnimatePresence>
        {confirm && (
          <CleanSheet key="confirm" count={confirm.length} bytes={bytes} onClose={() => setConfirm(null)}
            onClean={async password => {
              setBusy(true);
              try {
                await tgvio.clean(confirm.map(item => item.id), password);
                toast.success("已清理", formatBytes(bytes));
                setSelected(new Set());
                setConfirm(null);
              } finally {
                setBusy(false);
                void client.invalidateQueries({ queryKey: ["recycle"] });
                void client.invalidateQueries({ queryKey: ["tgvio-stats"] });
              }
            }} />
        )}
      </AnimatePresence>
    </div></Panel>
  );
}

const KEY_STORE = "ppeelist:115-key";

/**
 * 115 only empties its recycle bin with the account's six-digit security key
 * (安全密钥) when one is set. It is asked for here, kept for this browser
 * session only, and sent straight through to the drive.
 */
function CleanSheet({ count, bytes, onClose, onClean }: { count: number; bytes: number; onClose: () => void; onClean: (password: string) => Promise<void> }) {
  const [key, setKey] = useState(() => { try { return sessionStorage.getItem(KEY_STORE) ?? ""; } catch { return ""; } });
  const [problem, setProblem] = useState("");
  const [working, setWorking] = useState(false);
  const [scope, animateField] = useAnimate<HTMLLabelElement>();
  const submit = async (): Promise<void> => {
    setWorking(true);
    setProblem("");
    try {
      await onClean(key.trim());
      try { if (key.trim()) sessionStorage.setItem(KEY_STORE, key.trim()); } catch { /* optional */ }
    } catch (error) {
      const wrongKey = /密钥|key/i.test(rawMessage(error));
      setProblem(wrongKey ? (key ? "安全密钥不对，再输入一次" : "这个 115 账户设了安全密钥，请先输入") : reason(error));
      try { if (wrongKey) sessionStorage.removeItem(KEY_STORE); } catch { /* optional */ }
      if (scope.current) void animateField(scope.current, { x: [0, -10, 9, -6, 3, 0] }, { duration: 0.45 });
    }
    setWorking(false);
  };
  return (
    <Sheet open onClose={onClose} title={`永久删除 ${count} 项？`}
      footer={<><button className="btn btn-ghost" onClick={onClose}>取消</button>
        <button className="btn btn-danger" disabled={working} onClick={() => void submit()}>{working ? "正在清理…" : "永久删除"}</button></>}>
      <p className="text-muted">从 115 回收站彻底删除，共 {formatBytes(bytes)}，无法恢复。</p>
      <label ref={scope} className="mt-5 block">
        <span className="label">115 安全密钥</span>
        <input className="field font-mono tracking-[0.4em]" type="password" inputMode="numeric" autoComplete="off" maxLength={6} placeholder="6 位数字，没设置就留空"
          value={key} onChange={event => setKey(event.target.value.replace(/\D/g, ""))} onKeyDown={event => { if (event.key === "Enter") void submit(); }} aria-invalid={!!problem} />
        <AnimatePresence>
          {problem && <motion.span className="mt-2 block text-[12.5px] text-danger" initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>{problem}</motion.span>}
        </AnimatePresence>
        <span className="mt-1.5 block text-[12.5px] text-faint">在 115 的 账号安全 里设置的那个，只在本次浏览中记住。</span>
      </label>
    </Sheet>
  );
}

const CACHE_CAPS: [number, string][] = [
  [1024, "1 GB"],
  [2048, "2 GB"],
  [4096, "4 GB"],
  [0, "不限"],
];

function LocalCacheCard() {
  const client = useQueryClient();
  const [expanded, setExpanded] = useState(false);
  const query = useQuery({ enabled: expanded, queryKey: ["tgvio-cache"], queryFn: tgvio.cacheStatus, staleTime: 60_000, retry: false });
  const [busy, setBusy] = useState("");
  const [confirmBucket, setConfirmBucket] = useState("");

  if (query.isError) return <Panel title="本地缓存" onOpenChange={setExpanded} icon={HardDrivesIcon} fold summary="读取失败"><ErrorState compact error={query.error} onRetry={()=>query.refetch()}/></Panel>;
  const data: CacheStatus | undefined = query.data;
  const maxBytes = (data?.policy.max_cache_mb ?? 2048) * 1024 * 1024;
  const overCap = !!data && maxBytes > 0 && data.total_bytes > maxBytes;
  const disk = data?.disk;
  const diskRatio = disk && disk.total_bytes > 0 ? Math.min(1, disk.used_bytes / disk.total_bytes) : 0;

  const runPrune = async (mode: "orphans" | "lru" | "bucket" | "policy", opts?: { bucket?: string; max_cache_mb?: number }) => {
    const key = opts?.bucket ? `bucket:${opts.bucket}` : mode;
    setBusy(key);
    try {
      const res = await tgvio.cachePrune({ mode, ...opts });
      client.setQueryData(["tgvio-cache"], res.status);
      setConfirmBucket("");
      if (mode === "policy") {
        toast.success("缓存上限已更新", opts?.max_cache_mb ? `自动清理上限 ${opts.max_cache_mb / 1024} GB` : "已关闭自动上限");
      } else if (res.result.removed_files > 0) {
        toast.success(`已清理 ${res.result.removed_files} 个缓存文件`, `释放 ${formatBytes(res.result.freed_bytes)}`);
      } else {
        toast.info("本地缓存很干净", "没有需要清理的残留文件");
      }
    } catch (e) {
      toast.error("缓存操作失败", e);
    } finally {
      setBusy("");
    }
  };

  return (
    <Panel title="本地缓存" onOpenChange={setExpanded} icon={HardDrivesIcon} fold summary={data?(overCap?"超过上限 · ":"")+formatBytes(data.total_bytes):expanded?"读取中":"展开读取"}>
      <div className="py-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-[12.5px] text-muted tabular">
            {data
              ? `缓存共 ${formatBytes(data.total_bytes)}（${data.total_files.toLocaleString()} 个文件）${disk ? ` · VPS 剩余 ${formatBytes(disk.free_bytes)} / ${formatBytes(disk.total_bytes)}` : ""}`
              : "统计本地缓存目录中…"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 rounded-full bg-surface p-0.5 text-[12px] hairline" role="group" aria-label="自动缓存上限">
            <span className="px-2 text-[11.5px] text-faint">上限</span>
            {CACHE_CAPS.map(([mb, label]) => (
              <button key={mb} type="button" disabled={!!busy || !data}
                onClick={() => void runPrune("policy", { max_cache_mb: mb })}
                className={`rounded-full px-2.5 py-1 transition-colors ${(data?.policy.max_cache_mb ?? 2048) === mb ? "bg-accent text-accent-ink font-medium" : "text-muted hover:text-ink"}`}>
                {label}
              </button>
            ))}
          </div>
          <button type="button" className="btn btn-line h-9 px-3 text-[12.5px]" disabled={!!busy || !data}
            onClick={() => void runPrune("orphans")}>
            <BroomIcon size={15} />{busy === "orphans" ? "扫描清理中…" : "清理孤立缓存"}
          </button>
          {overCap && (
            <button type="button" className="btn btn-primary h-9 px-3 text-[12.5px]" disabled={!!busy}
              onClick={() => void runPrune("lru")}>
              {busy === "lru" ? "精简中…" : "立即按上限精简"}
            </button>
          )}
        </div>
      </div>

      {disk && disk.total_bytes > 0 && (
        <div className="mb-3 flex items-center gap-3 rounded-[12px] bg-surface px-3.5 py-2.5 hairline">
          <span className="shrink-0 text-sm text-muted">宿主机磁盘</span>
          <div className="h-2 flex-1 overflow-hidden rounded-full bg-[var(--hover)]">
            <div className={`h-full rounded-full transition-all ${diskRatio > 0.88 ? "bg-danger" : "bg-accent"}`} style={{ width: `${Math.round(diskRatio * 100)}%` }} />
          </div>
          <span className={`shrink-0 font-mono text-[12px] tabular ${diskRatio > 0.88 ? "text-danger font-medium" : "text-muted"}`}>
            {Math.round(diskRatio * 100)}%
          </span>
        </div>
      )}

      {query.isPending && <div className="space-y-1.5">{[0, 1, 2].map(i => <div key={i} className="skeleton h-11 rounded-xl" />)}</div>}
      {data && (
        <ul className="divide-y divide-line overflow-hidden rounded-[var(--radius-tile)] bg-surface hairline">
          {data.buckets.map(b => {
            const asking = confirmBucket === b.id;
            const working = busy === `bucket:${b.id}`;
            return (
              <li key={b.id} className="flex items-center gap-3 px-3.5 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="text-[13.5px] font-medium text-ink">{b.label}</p>
                  <p className="text-[11.5px] text-faint tabular">
                    {b.files.toLocaleString()} 个文件 · {b.id === "staged" ? "由上传任务管理，不参与缓存清理" : b.rebuildable ? "可随时重建" : "仅清理孤立残留"}
                  </p>
                </div>
                <span className="w-20 shrink-0 text-right font-mono text-[13px] font-medium text-ink tabular">{formatBytes(b.bytes)}</span>
                <div className="flex shrink-0 items-center justify-end min-w-[68px]">
                  {b.rebuildable && b.files > 0 ? (
                    asking ? (
                      <div className="flex items-center gap-1.5">
                        <button type="button" disabled={working} className="btn btn-danger h-8 px-2.5 text-[12px]" onClick={() => void runPrune("bucket", { bucket: b.id })}>
                          {working ? "清空中…" : "确认清空"}
                        </button>
                        <button type="button" className="btn btn-ghost h-8 px-2 text-[12px]" onClick={() => setConfirmBucket("")}>取消</button>
                      </div>
                    ) : (
                      <button type="button" disabled={!!busy} className="btn btn-ghost h-8 px-2.5 text-sm text-muted hover:text-danger" onClick={() => setConfirmBucket(b.id)}>
                        <TrashIcon size={14} />清空
                      </button>
                    )
                  ) : (
                    <span className="text-[11px] text-faint">受保护</span>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {data?.policy.last_prune_at ? (
        <p className="mt-2 text-[12px] text-faint tabular">
          上次清理：{formatDate(data.policy.last_prune_at * 1000)}
          {data.policy.last_pruned_files ? ` · 删除 ${data.policy.last_pruned_files} 项，释放 ${formatBytes(data.policy.last_pruned_bytes ?? 0)}` : " · 无残留文件"}
        </p>
      ) : null}
    </div></Panel>
  );
}

function ReadNote({ query }: { query: { isError: boolean; isFetching: boolean; dataUpdatedAt: number } }) {
  if (!query.dataUpdatedAt) return null;
  return query.isError ? <span className="block text-danger">刷新失败，以下为上次读取（{formatDate(query.dataUpdatedAt)}）</span>
    : query.isFetching ? <span className="block">正在刷新，上次读取：{formatDate(query.dataUpdatedAt)}</span> : null;
}

export default function Overview() {
  const [, navigate] = useLocation();
  const stats = useQuery({ queryKey: ["tgvio-stats"], queryFn: tgvio.stats, refetchInterval: 15_000, retry: false });
  const mounts = useQuery({ queryKey: ["storages"], queryFn: storages.list, retry: false });
  const userId = useSession(s => s.me?.id ?? 0);
  const offlineUndone = useQuery({ queryKey: ["tasks", userId, "offline_download", "undone"], queryFn: async ({ signal }) => (await tasks.undone("offline_download", signal)) ?? [], refetchInterval: 15_000, retry: false });
  const offlineDone = useQuery({ queryKey: ["tasks", userId, "offline_download", "done"], queryFn: async ({ signal }) => (await tasks.done("offline_download", signal)) ?? [], staleTime: 30_000, retry: false });
  const client = useQueryClient();
  const list = mounts.data?.content ?? [];
  const enabledMounts = list.filter(item => !item.disabled);
  const brokenMounts = enabledMounts.filter(item => item.status !== "work");
  const broken = brokenMounts.length;
  const space = stats.data?.space;
  const lowSpace = !!(!stats.isError && space?.total_bytes && ((space.free_bytes ?? 0) < 50 * 1024 ** 3 || (space.used_bytes ?? 0) / space.total_bytes > 0.92));
  const runningOffline = offlineUndone.data?.length ?? 0;
  const recentDoneOffline = (offlineDone.data ?? []).slice(0, 5);
  const counters = Object.entries(stats.data?.counters ?? {}).sort(([a], [b]) => a.localeCompare(b));
  const state = Object.entries(stats.data?.state ?? {});
  return (
    <div className="manage-overview">
      <PageHeader title="概览" detail={stats.isError ? (stats.data ? "统计刷新失败，容量与访问统计为上次结果" : "统计暂不可用") : stats.data ? `运行 ${formatDuration(stats.data.uptime_seconds)}` : " "}>
        <button className="btn btn-line" onClick={() => {
          void client.invalidateQueries({ queryKey: ["devices"] });
          void client.invalidateQueries({ queryKey: ["recycle"] });
          void client.invalidateQueries({ queryKey: ["tgvio-stats"] });
          void client.invalidateQueries({ queryKey: ["tgvio-cache"] });
          void client.invalidateQueries({ queryKey: ["storages"] });
          void client.invalidateQueries({ queryKey: ["tasks", userId, "offline_download", "undone"] });
          void client.invalidateQueries({ queryKey: ["tasks", userId, "offline_download", "done"] });
        }}><ArrowClockwiseIcon size={16} />刷新</button>
      </PageHeader>

      {/* 115 Account Health & Offline Alert Strip */}
      <section className="grid gap-3 sm:grid-cols-2">
        {!mounts.data ? (
          <div className="rounded-[14px] bg-surface p-4 hairline" aria-live="polite">
            <p className={mounts.isError ? "font-semibold text-danger" : "font-semibold text-ink"}>
              {mounts.isError ? "存储状态暂不可用" : "正在读取存储状态"}
            </p>
            {mounts.isError && <button type="button" className="btn btn-line mt-2 h-8" onClick={() => void mounts.refetch()}>重试读取存储</button>}
          </div>
        ) : broken > 0 ? (
          <div className="flex items-center justify-between gap-3 rounded-[14px] bg-danger/10 p-4 hairline">
            <div className="flex min-w-0 items-start gap-2.5">
              <WarningCircleIcon size={20} weight="fill" className="mt-0.5 shrink-0 text-danger" />
              <div className="min-w-0">
                <p className="text-[15px] font-semibold text-danger">存储连接异常（{broken} 个）</p>
                <div className="mt-0.5 text-sm text-muted"><ReadNote query={mounts} /></div>
                <p className="mt-0.5 truncate text-sm text-muted">
                  {brokenMounts.map(m => `${m.mount_path}: ${m.status}`).join("；")}
                </p>
              </div>
            </div>
            <button type="button" className="btn btn-line h-8 shrink-0 px-3 text-[12px]" onClick={() => navigate("/@manage/storages")}>
              去修复
            </button>
          </div>
        ) : (
          <div className={`flex items-center justify-between gap-3 rounded-[14px] p-4 hairline ${lowSpace ? "bg-amber-500/10" : "bg-surface"}`}>
            <div className="flex min-w-0 items-start gap-2.5">
              {lowSpace
                ? <WarningCircleIcon size={20} weight="fill" className="mt-0.5 shrink-0 text-amber-500" />
                : enabledMounts.length > 0 && !mounts.isError
                  ? <CheckCircleIcon size={20} weight="fill" className="mt-0.5 shrink-0 text-accent-text" />
                  : <HardDrivesIcon size={20} className="mt-0.5 shrink-0 text-muted" />}
              <div className="min-w-0">
                <div className="text-sm text-muted"><ReadNote query={mounts} /></div>
                <p className="text-[15px] font-semibold text-ink">
                  {enabledMounts.length ? "已启用挂载均在线" : "未配置已启用的存储"}
                </p>
                <p className="mt-0.5 truncate text-sm text-muted">
                  {lowSpace
                    ? `网盘剩余空间偏低，仅剩 ${formatBytes(space?.free_bytes ?? 0)}，可检查回收站`
                    : enabledMounts.length ? `${enabledMounts.length} 个在线 · 共 ${list.length} 个挂载` : "请添加或启用存储"}
                </p>
              </div>
            </div>
          </div>
        )}

        <div className="flex items-center justify-between gap-3 rounded-[14px] bg-surface p-4 hairline">
          <div className="flex min-w-0 items-start gap-2.5">
            <CloudArrowDownIcon size={20} className={`mt-0.5 shrink-0 ${runningOffline > 0 ? "text-accent-text" : "text-muted"}`} />
            <div className="min-w-0">
              <p className="text-[15px] font-semibold text-ink tabular">
                {offlineUndone.dataUpdatedAt
                  ? (runningOffline > 0 ? `离线下载队列待处理 ${runningOffline} 项` : "离线下载队列空闲")
                  : (offlineUndone.isError ? "离线下载队列暂不可用" : "正在读取离线下载队列")}
              </p>
              <div className="mt-0.5 text-sm text-muted"><ReadNote query={offlineUndone} /></div>
              <div className="mt-0.5 text-sm text-muted">
                <ReadNote query={offlineDone} />
                <p className="truncate">
                  {offlineDone.dataUpdatedAt
                    ? (recentDoneOffline.length ? `最近结束：${recentDoneOffline[0].name}` : "暂无完成记录")
                    : (offlineDone.isError ? "近期离线完成记录暂不可用" : "正在读取近期离线完成记录")}
                </p>
              </div>
            </div>
          </div>
          <button type="button" className="btn btn-line h-8 shrink-0 px-3 text-[12px]" onClick={() => navigate("/@manage/tasks")}>
            任务详情
          </button>
        </div>
      </section>

      <div className="manage-primary">
        {space?.total_bytes ? <Quota total={space.total_bytes} used={space.used_bytes??0} free={space.free_bytes??Math.max(0,space.total_bytes-(space.used_bytes??0))}/> :
          <div className="manage-quota"><h3 className="flex items-center gap-2 font-semibold"><HardDrivesIcon size={20}/>115 网盘</h3>
            <p className="mt-4 text-muted">{space?.error || (stats.isPending?"读取中…":"容量暂不可用")}</p>
          </div>}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {shortcuts.map(([path,name,Glyph])=><Link key={path} href={settingsPath(path)} className="manage-quick">
            <Glyph size={22} weight="duotone"/><span>{name}</span><ArrowUpRightIcon className="ml-auto" size={15}/>
          </Link>)}
        </div>
      </div>
      <h3 className="mt-3 text-lg font-semibold">统计与维护</h3>
      {(counters.length > 0 || state.length > 0) && (
        <Panel title="115 访问统计" icon={ChartBarIcon} fold summary={counters.length+state.length+" 项"}>
          <div className="grid grid-cols-2 gap-x-8 gap-y-5 pb-5 sm:grid-cols-3 lg:grid-cols-4">
            {counters.map(([key, value], index) => <Stat key={key} index={index} label={key} value={<NumberRoll value={value} format={n => Math.round(n).toLocaleString()} />} />)}
            {state.map(([key, value], index) => (
              <Stat key={key} index={counters.length + index} label={key} value={<span className="text-[14px] font-medium">{typeof value === "object" ? JSON.stringify(value) : String(value)}</span>} />
            ))}
          </div>
        </Panel>
      )}

      <LocalCacheCard />

      <Recycle />
    </div>
  );
}
