import {
  ArrowLeftIcon, ArrowsClockwiseIcon, CheckIcon, CloudArrowDownIcon, EyeIcon, EyeSlashIcon, FilmSlateIcon, FolderOpenIcon, LockKeyIcon, LockSimpleIcon, MagnetIcon, MagnifyingGlassIcon, PlayIcon, RectangleIcon, SparkleIcon, SquareHalfIcon, UserIcon,
} from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { motion } from "motion/react";
import { useEffect, useMemo, useState } from "react";
import { useLocation } from "wouter";
import { adult, adultImageSrc, type AdultItem, type AdultMeta, type AdultRenameStep } from "../api/adult";
import * as fs from "../api/fs";
import type { ResourceHit } from "../api/resources";
import { ErrorState } from "../components/ErrorState";
import { Sheet } from "../components/Sheet";
import { ThemeButton } from "../components/TopBar";
import { formatBytes } from "../lib/format";
import { spring } from "../lib/motion";
import { encodePath } from "../lib/path";
import { watched } from "../lib/progress";
import { toast } from "../stores/toast";

type AdultFilter = "all" | "中字" | "4K" | "破解" | "无码" | "unwatched";
type AdultSort = "recent" | "date" | "code" | "runtime";

const FILTERS: [AdultFilter, string][] = [
  ["all", "全部"],
  ["中字", "中字"],
  ["4K", "4K"],
  ["破解", "破解"],
  ["无码", "无码"],
  ["unwatched", "未看"],
];

const SORTS: [AdultSort, string][] = [
  ["recent", "最近添加"],
  ["date", "发行日期"],
  ["code", "番号"],
  ["runtime", "片长"],
];

function VaultGate({ onUnlocked }: { onUnlocked: () => void }) {
  const [, navigate] = useLocation();
  const [pwd, setPwd] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const submit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    if (!pwd.trim() || busy) return;
    setBusy(true);
    setErr("");
    try {
      await adult.unlock(pwd);
      setPwd("");
      onUnlocked();
    } catch {
      setErr("私密密码不对，请重试");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid min-h-dvh place-items-center px-4">
      <motion.div className="w-full max-w-[380px] rounded-[var(--radius-sheet)] bg-surface p-6 hairline"
        style={{ boxShadow: "var(--shadow-float)" }}
        initial={{ opacity: 0, y: 18, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={spring.soft}>
        <div className="flex items-center justify-between">
          <span className="grid size-11 place-items-center rounded-[12px] bg-accent-soft text-accent-text">
            <LockKeyIcon size={22} weight="fill" />
          </span>
          <button type="button" className="btn btn-ghost h-9 px-2.5 text-[13px]" onClick={() => navigate("/")}>
            <ArrowLeftIcon size={15} />返回文件
          </button>
        </div>
        <h1 className="mt-4 text-[19px] font-semibold tracking-[-0.02em]">私密片库已上锁</h1>
        <p className="mt-1 text-[13px] leading-relaxed text-muted">输入独立访问密码以解锁。未解锁前不会加载任何封面或列表信息。</p>
        <form className="mt-5 space-y-3" onSubmit={e => void submit(e)}>
          <input
            type="password"
            className="field h-11 text-[15px]"
            placeholder="输入独立访问密码"
            value={pwd}
            onChange={e => { setPwd(e.target.value); setErr(""); }}
            autoFocus
            aria-label="私密片库访问密码"
          />
          {err && <p className="text-[12.5px] text-danger">{err}</p>}
          <button type="submit" className="btn btn-primary h-11 w-full text-[14px]" disabled={!pwd.trim() || busy}>
            {busy ? "验证中…" : "解锁进入"}
          </button>
        </form>
      </motion.div>
    </div>
  );
}

function AdultResourceThumb({ src, blur }: { src: string; blur: boolean }) {
  const [failed, setFailed] = useState(false);
  const [peek, setPeek] = useState(false);
  if (!src || failed) return null;
  const blurred = blur && !peek;
  return (
    <div
      className="relative aspect-[16/10] w-[92px] shrink-0 overflow-hidden rounded-[8px] bg-surface hairline sm:w-[116px]"
      onMouseEnter={() => setPeek(true)}
      onMouseLeave={() => setPeek(false)}
      onTouchStart={() => setPeek(true)}
      onTouchEnd={() => setPeek(false)}
    >
      <img
        src={adultImageSrc(src)}
        alt=""
        loading="lazy"
        onError={() => setFailed(true)}
        className={`size-full object-cover transition-[filter,transform] duration-200 ${blurred ? "scale-110 blur-[14px]" : "scale-100 blur-0"}`}
      />
    </div>
  );
}

function AdultResourceSheet({ defaultDir, blur, onClose }: { defaultDir: string; blur: boolean; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [searched, setSearched] = useState("");
  const [saving, setSaving] = useState<Set<string>>(new Set());
  const [done, setDone] = useState<Set<string>>(new Set());

  const searchQuery = useQuery({
    queryKey: ["adult-resource-search", searched],
    queryFn: () => adult.searchResources(searched),
    enabled: !!searched,
    staleTime: 5 * 60_000,
    retry: false,
  });

  const saveHit = async (hit: ResourceHit): Promise<void> => {
    if (!defaultDir) {
      toast.error("还没有配置私密片库目录", "请先在 设置 › 私密片库 添加生效目录");
      return;
    }
    setSaving(s => new Set(s).add(hit.id));
    try {
      const tools = await fs.offlineTools(defaultDir);
      const tool = tools.find(item => fs.nativeOfflineTools.includes(item)) ?? tools[0];
      if (!tool) throw new Error("目标目录所在网盘不支持离线下载");
      await fs.offlineDownload(defaultDir, [hit.url], tool, "delete_on_upload_succeed");
      setDone(s => new Set(s).add(hit.id));
      toast.success("已添加到私密目录离线下载", `保存到 ${defaultDir}`);
    } catch (e) {
      toast.error("离线下载没有添加成功", e);
    } finally {
      setSaving(s => { const n = new Set(s); n.delete(hit.id); return n; });
    }
  };

  const items = searchQuery.data?.items ?? [];
  const sources = searchQuery.data?.sources ?? [];

  return (
    <Sheet open onClose={onClose} width={680} title="私密找资源">
      <form className="flex items-center gap-2" onSubmit={e => { e.preventDefault(); if (query.trim()) setSearched(query.trim()); }}>
        <div className="relative flex-1">
          <MagnifyingGlassIcon size={17} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-faint" />
          <input type="text" inputMode="search" enterKeyHint="search" className="field h-11 pl-10 pr-4 text-[15px]"
            value={query} onChange={e => setQuery(e.target.value)}
            placeholder="输入番号或演员名（如 DEMO-001）…" autoFocus aria-label="番号或演员名" />
        </div>
        <button type="submit" className="btn btn-primary h-11 shrink-0 px-4 text-[14px]" disabled={!query.trim() || searchQuery.isFetching}>
          {searchQuery.isFetching ? "搜索中…" : "搜索"}
        </button>
      </form>

      {defaultDir && (
        <p className="mt-2 text-[12px] text-faint">离线下载将自动保存到私密目录：<span className="font-mono">{defaultDir}</span></p>
      )}

      {searched && searchQuery.isPending && (
        <ul className="mt-3 space-y-2">
          {Array.from({ length: 4 }, (_, i) => <li key={i} className="skeleton h-16 rounded-[12px]" style={{ opacity: 1 - i * 0.18 }} />)}
        </ul>
      )}
      {searched && searchQuery.isError && <ErrorState compact className="mt-3" error={searchQuery.error} onRetry={() => searchQuery.refetch()} />}
      {searched && !searchQuery.isPending && !searchQuery.isError && items.length === 0 && (
        <p className="mt-8 text-center text-[13.5px] text-muted">没有找到「{searched}」的相关资源。</p>
      )}
      {items.length > 0 && (
        <div className="mt-3 max-h-[50dvh] overflow-y-auto pr-0.5">
          <ul className="space-y-1.5">
            {items.slice(0, 30).map(item => {
              const isSaving = saving.has(item.id);
              const isDone = done.has(item.id);
              return (
                <li key={item.id} className="flex items-center gap-3 rounded-[12px] px-2.5 py-2 hover:bg-[var(--hover)]">
                  {item.cover && <AdultResourceThumb src={item.cover} blur={blur} />}
                  <div className="min-w-0 flex-1">
                    <p className="line-clamp-2 break-words [overflow-wrap:anywhere] text-[13.5px] font-medium leading-snug text-ink">{item.title}</p>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11.5px] text-faint tabular">
                      {(item.tags ?? []).map(tag => (
                        <span key={tag} className={`rounded-[6px] px-1.5 py-px text-[11px] ${tag === "中字" ? "bg-accent-soft text-accent-text" : "text-muted hairline"}`}>{tag}</span>
                      ))}
                      <span>{item.source}</span>
                      {item.size ? <span>{formatBytes(item.size)}</span> : item.size_str ? <span>{item.size_str}</span> : null}
                      {item.seeders ? <span>{item.seeders} 做种</span> : null}
                    </div>
                  </div>
                  <button type="button" disabled={isSaving || isDone} onClick={() => void saveHit(item)}
                    className={`btn h-9 shrink-0 px-3 text-[12.5px] ${isDone ? "btn-line text-accent-text" : "btn-line hover:border-[var(--accent)] hover:text-accent-text"}`}>
                    {isDone ? <><CheckIcon size={14} weight="bold" />已添加</> : isSaving ? "提交中…" : <><CloudArrowDownIcon size={14} />离线</>}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {searched && sources.length > 0 && !searchQuery.isPending && (
        <p className="mt-2.5 flex flex-wrap gap-x-2.5 text-[11.5px] text-faint tabular">
          {sources.map(src => <span key={src.id} title={src.error || undefined}>{src.name} {src.error ? "不可用" : src.count}</span>)}
        </p>
      )}
    </Sheet>
  );
}

function AdultRenameSheet({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [withActor, setWithActor] = useState(true);
  const [busy, setBusy] = useState(false);
  const planQuery = useQuery({
    queryKey: ["adult-rename-plan", withActor],
    queryFn: () => adult.renamePlan(withActor),
    staleTime: 0,
  });
  const steps: AdultRenameStep[] = planQuery.data?.steps ?? [];

  const apply = async (): Promise<void> => {
    if (!steps.length || busy) return;
    setBusy(true);
    try {
      const res = await adult.renameApply(steps);
      toast.success(`已整理 ${res.done} 个文件`, res.errors?.length ? `有 ${res.errors.length} 项跳过` : undefined);
      onDone();
      onClose();
    } catch (e) {
      toast.error("整理失败", e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open onClose={onClose} width={620} title="按番号整理命名"
      footer={<>
        <label className="mr-auto flex cursor-pointer items-center gap-2 text-[13px]">
          <button type="button" role="switch" aria-checked={withActor} className="switch" onClick={() => setWithActor(v => !v)} aria-label="包含演员名" />
          带演员名前缀
        </label>
        <button className="btn btn-primary" disabled={!steps.length || busy} onClick={() => void apply()}>
          {busy ? "整理中…" : `应用 ${steps.length} 项改名`}
        </button>
      </>}>
      {planQuery.isPending && <div className="skeleton h-32 rounded-[12px]" />}
      {planQuery.isError && <ErrorState compact error={planQuery.error} onRetry={() => planQuery.refetch()} />}
      {!planQuery.isPending && !planQuery.isError && steps.length === 0 && (
        <p className="py-8 text-center text-[13.5px] text-muted">所有已识别番号的文件命名都已经很规范，无需改动。</p>
      )}
      {steps.length > 0 && (
        <ul className="max-h-[50dvh] divide-y divide-line overflow-y-auto text-[12.5px]">
          {steps.map(st => (
            <li key={st.dir + "/" + st.old_name} className="py-2.5">
              <p className="truncate font-mono text-faint line-through">{st.old_name}</p>
              <p className="mt-0.5 truncate font-mono font-medium text-accent-text">{st.new_name}</p>
            </li>
          ))}
        </ul>
      )}
    </Sheet>
  );
}

function AdultDetailSheet({ item, blur, onClose, onUpdated }: {
  item: AdultItem; blur: boolean; onClose: () => void; onUpdated: () => void;
}) {
  const [, navigate] = useLocation();
  const [scrapeQ, setScrapeQ] = useState(item.code || item.name);
  const [results, setResults] = useState<AdultMeta[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [binding, setBinding] = useState(false);

  const runSearch = async (): Promise<void> => {
    if (!scrapeQ.trim()) return;
    setSearching(true);
    try {
      const r = await adult.searchMeta(scrapeQ.trim());
      setResults(r.results);
      if (!r.results.length) toast.info("没有查到匹配番号", "可以换个番号格式再试");
    } catch (e) {
      toast.error("刮削查询失败", e);
    } finally {
      setSearching(false);
    }
  };

  const bindMeta = async (meta: AdultMeta): Promise<void> => {
    setBinding(true);
    try {
      await adult.setMeta(item.key, meta);
      toast.success("已更新影片信息", meta.code || meta.title);
      onUpdated();
      onClose();
    } catch (e) {
      toast.error("保存失败", e);
    } finally {
      setBinding(false);
    }
  };

  const coverSrc = adultImageSrc(item.cover || item.thumb);

  return (
    <Sheet open onClose={onClose} width={620} title={item.code || item.name}
      footer={<>
        <button className="btn btn-line mr-auto" onClick={() => { onClose(); navigate(encodePath(item.dir)); }}>
          <FolderOpenIcon size={15} />打开所在目录
        </button>
        <button className="btn btn-primary" onClick={() => { onClose(); navigate(encodePath(item.path)); }}>
          <PlayIcon size={15} weight="fill" />立即播放
        </button>
      </>}>
      <div className={blur ? "cover-blur" : ""}>
        {coverSrc && (
          <div className="mb-4 overflow-hidden rounded-[12px] bg-surface hairline">
            <img src={coverSrc} alt="" className="thumb max-h-[260px] w-full object-cover" />
          </div>
        )}
      </div>
      <h3 className="text-[15.5px] font-semibold leading-snug text-ink">{item.title || item.name}</h3>
      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[12px] text-muted tabular">
        {item.code && <span className="rounded-[6px] bg-accent text-accent-ink px-1.5 py-px font-mono font-medium">{item.code}</span>}
        {(item.file_tags ?? []).map(tag => (
          <span key={tag} className={`rounded-[6px] px-1.5 py-px ${tag === "中字" ? "bg-accent-soft text-accent-text" : "hairline"}`}>{tag}</span>
        ))}
        {item.date && <span>{item.date}</span>}
        {item.runtime ? <span>{item.runtime} 分钟</span> : null}
        {item.studio && <span>{item.studio}</span>}
        {item.size ? <span>{formatBytes(item.size)}</span> : null}
      </div>
      {item.actors && item.actors.length > 0 && (
        <p className="mt-2 text-[12.5px] text-muted"><span className="text-faint">演员：</span>{item.actors.join("、")}</p>
      )}
      {item.genres && item.genres.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1">
          {item.genres.slice(0, 10).map(g => (
            <span key={g} className="rounded-[6px] px-1.5 py-px text-[11px] text-faint hairline">{g}</span>
          ))}
        </div>
      )}

      {/* Manual re-scrape */}
      <div className="mt-5 border-t border-line pt-4">
        <p className="text-[12.5px] font-medium text-muted">手动按番号重新刮削</p>
        <div className="mt-2 flex gap-2">
          <input className="field h-9 font-mono text-[13px]" value={scrapeQ} onChange={e => setScrapeQ(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter") void runSearch(); }} placeholder="输入番号，如 DEMO-001" />
          <button type="button" className="btn btn-line h-9 shrink-0 px-3 text-[13px]" disabled={searching} onClick={() => void runSearch()}>
            {searching ? "查询中…" : "刮削"}
          </button>
        </div>
        {results && results.length > 0 && (
          <ul className="mt-2.5 space-y-1.5">
            {results.map((m, idx) => (
              <li key={idx} className="flex items-center justify-between gap-2 rounded-[10px] p-2 hairline">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] font-medium">{m.code} · {m.title}</p>
                  <p className="truncate text-[11.5px] text-faint">{[m.date, m.studio, ...(m.actors ?? [])].filter(Boolean).join(" · ")} ({m.source})</p>
                </div>
                <button type="button" className="btn btn-primary h-8 shrink-0 px-3 text-[12px]" disabled={binding} onClick={() => void bindMeta(m)}>选用</button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Sheet>
  );
}

export default function AdultLibrary() {
  const [, navigate] = useLocation();
  const client = useQueryClient();
  const statusQuery = useQuery({ queryKey: ["adult-status"], queryFn: adult.status, staleTime: 30_000 });
  const unlocked = !!statusQuery.data?.unlocked;
  const enabled = !!statusQuery.data?.enabled;

  const libQuery = useQuery({
    queryKey: ["adult-library"],
    queryFn: adult.library,
    enabled: enabled && unlocked,
    staleTime: 60_000,
    retry: false,
    refetchInterval: q => {
      const data = q.state.data;
      return data && (data.pending_thumbs ?? 0) > 0 && q.state.dataUpdateCount < 25 ? 4000 : false;
    },
  });

  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<AdultFilter>("all");
  const [actor, setActor] = useState("");
  const [sortBy, setSortBy] = useState<AdultSort>("recent");
  const [aspectOverride, setAspectOverride] = useState<"landscape" | "portrait" | null>(null);
  const [blurOverride, setBlurOverride] = useState<boolean | null>(null);
  const [scanning, setScanning] = useState(false);
  const [activeItem, setActiveItem] = useState<AdultItem | null>(null);
  const [finderOpen, setFinderOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);

  useEffect(() => { document.title = "私密片库"; }, []);

  const items = libQuery.data?.items ?? [];
  const blur = blurOverride ?? (libQuery.data?.blur ?? statusQuery.data?.blur ?? true);
  const aspect = aspectOverride ?? (libQuery.data?.aspect ?? statusQuery.data?.aspect ?? "landscape");
  const defaultDir = libQuery.data?.paths?.[0] ?? statusQuery.data?.paths?.[0] ?? "";

  const topActors = useMemo(() => {
    const counts = new Map<string, number>();
    for (const it of items) {
      for (const a of it.actors ?? []) counts.set(a, (counts.get(a) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);
  }, [items]);

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = items.filter(it => {
      if (actor && !(it.actors ?? []).includes(actor)) return false;
      if (filter === "unwatched" && watched(it.path) >= 0.9) return false;
      if (filter !== "all" && filter !== "unwatched" && !(it.file_tags ?? []).includes(filter)) return false;
      if (!needle) return true;
      return (
        (it.code ?? "").toLowerCase().includes(needle) ||
        (it.title ?? "").toLowerCase().includes(needle) ||
        (it.name ?? "").toLowerCase().includes(needle) ||
        (it.studio ?? "").toLowerCase().includes(needle) ||
        (it.actors ?? []).some(a => a.toLowerCase().includes(needle)) ||
        (it.genres ?? []).some(g => g.toLowerCase().includes(needle))
      );
    });
    return [...list].sort((a, b) => {
      if (sortBy === "date") return (b.date ?? "").localeCompare(a.date ?? "") || b.at - a.at;
      if (sortBy === "code") return (a.code || a.name).localeCompare(b.code || b.name);
      if (sortBy === "runtime") return (b.runtime ?? 0) - (a.runtime ?? 0);
      return b.at - a.at;
    });
  }, [items, q, filter, actor, sortBy]);

  if (statusQuery.isPending) return <div className="mx-auto max-w-[1280px] p-8"><div className="skeleton h-48 rounded-[16px]" /></div>;
  if (statusQuery.isError) return <div className="mx-auto max-w-[720px] p-8"><ErrorState error={statusQuery.error} onRetry={() => statusQuery.refetch()} /></div>;
  if (!enabled) {
    return (
      <div className="grid min-h-dvh place-items-center px-4">
        <div className="max-w-[420px] text-center">
          <LockKeyIcon size={36} className="mx-auto text-faint" />
          <h1 className="mt-3 text-[18px] font-semibold">私密片库尚未开启</h1>
          <p className="mt-1 text-[13px] text-muted">请前往「管理 › 设置 › 私密片库」开启并选择独立生效目录。</p>
          <div className="mt-5 flex justify-center gap-2">
            <button className="btn btn-line" onClick={() => navigate("/")}>返回文件</button>
            <button className="btn btn-primary" onClick={() => navigate("/@manage/settings")}>前往设置</button>
          </div>
        </div>
      </div>
    );
  }
  if (!unlocked) {
    return <VaultGate onUnlocked={() => { void client.invalidateQueries({ queryKey: ["adult-status"] }); void client.invalidateQueries({ queryKey: ["adult-library"] }); }} />;
  }

  const runScan = async (): Promise<void> => {
    setScanning(true);
    try {
      const r = await adult.scan();
      toast.success(`已扫描 ${r.scanned} 个影片`, r.stats.pending ? `正在后台自动刮削 ${r.stats.pending} 项` : undefined);
      void client.invalidateQueries({ queryKey: ["adult-library"] });
    } catch (e) {
      toast.error("扫描失败", e);
    } finally {
      setScanning(false);
    }
  };

  const lockNow = async (): Promise<void> => {
    await adult.lock();
    void client.invalidateQueries({ queryKey: ["adult-status"] });
    void client.removeQueries({ queryKey: ["adult-library"] });
    toast.info("私密片库已上锁");
  };

  return (
    <div className={`min-h-dvh ${blur ? "cover-blur" : ""}`}>
      {/* Sticky Top Bar */}
      <header className="glass sticky top-0 z-20 border-b border-line pt-[env(safe-area-inset-top)]">
        <div className="mx-auto flex h-[60px] max-w-[1400px] items-center gap-1.5 px-3 sm:gap-2 sm:px-8">
          <button className="btn btn-ghost -ml-2 px-2.5" onClick={() => navigate("/")} aria-label="返回文件">
            <ArrowLeftIcon size={17} /><span className="max-sm:hidden">文件</span>
          </button>
          <div className="flex min-w-0 items-center gap-1.5 sm:gap-2">
            <LockKeyIcon size={18} weight="fill" className="shrink-0 text-accent-text" />
            <h1 className="truncate text-[15.5px] font-semibold tracking-[-0.02em] sm:text-[16px]">私密片库</h1>
            <span className="shrink-0 text-[12.5px] text-faint tabular">{filtered.length}</span>
          </div>
          <div className="flex-1" />
          <button className="btn btn-line h-9 px-2.5 text-[13px] sm:px-3" disabled={scanning} onClick={() => void runScan()} title="扫描目录并自动刮削">
            <ArrowsClockwiseIcon size={15} className={scanning ? "spin" : ""} /><span className="max-sm:hidden">{scanning ? "扫描中" : "扫描"}</span>
          </button>
          <button className="btn btn-primary h-9 px-2.5 text-[13px] sm:px-3" onClick={() => setFinderOpen(true)}>
            <MagnetIcon size={15} /><span className="max-sm:hidden">找资源</span>
          </button>
          <button className="icon-btn" onClick={() => setRenameOpen(true)} title="按番号整理命名" aria-label="按番号整理命名">
            <SparkleIcon size={16} />
          </button>
          <button className="icon-btn max-sm:hidden" onClick={() => setAspectOverride(aspect === "landscape" ? "portrait" : "landscape")}
            title={aspect === "landscape" ? "切换竖版海报" : "切换横版封面"} aria-label="切换封面比例">
            {aspect === "landscape" ? <SquareHalfIcon size={16} /> : <RectangleIcon size={16} />}
          </button>
          <button className="icon-btn" onClick={() => setBlurOverride(!blur)}
            title={blur ? "关闭防窥模糊" : "开启防窥模糊"} aria-label="切换防窥模糊">
            {blur ? <EyeSlashIcon size={16} /> : <EyeIcon size={16} />}
          </button>
          {statusQuery.data?.has_password && (
            <button className="icon-btn text-accent-text" onClick={() => void lockNow()} title="立即上锁" aria-label="立即上锁">
              <LockSimpleIcon size={16} weight="fill" />
            </button>
          )}
          <div className="max-sm:hidden"><ThemeButton /></div>
        </div>
      </header>

      <main className="mx-auto max-w-[1400px] px-3 pb-24 pt-6 sm:px-8">
        {/* Search + Filter + Sort */}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="relative max-w-[360px] flex-1">
            <MagnifyingGlassIcon size={16} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-faint" />
            <input className="field h-10 pl-9 pr-3 text-[14px]" value={q} onChange={e => setQ(e.target.value)}
              placeholder="搜番号、演员、片商或标题…" aria-label="筛选私密片库" />
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {FILTERS.map(([key, label]) => (
              <button key={key} type="button" onClick={() => setFilter(key)}
                className={`rounded-full px-3 py-1 text-[12.5px] transition-colors ${filter === key ? "bg-accent text-accent-ink font-medium" : "text-muted hairline hover:text-ink"}`}>
                {label}
              </button>
            ))}
            <span className="mx-1 h-4 w-px bg-line max-sm:hidden" />
            {SORTS.map(([key, label]) => (
              <button key={key} type="button" onClick={() => setSortBy(key)}
                className={`rounded-[8px] px-2 py-1 text-[12px] transition-colors ${sortBy === key ? "bg-accent-soft font-medium text-accent-text" : "text-faint hover:text-ink"}`}>
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Actor quick chips */}
        {topActors.length > 0 && (
          <div className="mt-3 flex items-center gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none]">
            <span className="inline-flex shrink-0 items-center gap-1 text-[12px] text-faint"><UserIcon size={13} />演员</span>
            {actor && (
              <button type="button" onClick={() => setActor("")} className="shrink-0 rounded-full bg-surface px-2.5 py-0.5 text-[12px] text-muted hairline hover:text-ink">
                全部
              </button>
            )}
            {topActors.map(([name, cnt]) => (
              <button key={name} type="button" onClick={() => setActor(cur => cur === name ? "" : name)}
                className={`shrink-0 rounded-full px-2.5 py-0.5 text-[12px] transition-colors tabular ${actor === name ? "bg-accent text-accent-ink font-medium" : "text-muted hairline hover:text-ink"}`}>
                {name} {cnt}
              </button>
            ))}
          </div>
        )}

        {/* Content Grid */}
        {libQuery.isPending && (
          <div className="mt-6 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
            {Array.from({ length: 8 }, (_, i) => <div key={i} className={`skeleton rounded-[14px] ${aspect === "landscape" ? "aspect-[16/10]" : "aspect-[2/3]"}`} />)}
          </div>
        )}

        {libQuery.isError && <ErrorState className="mt-6" error={libQuery.error} onRetry={() => libQuery.refetch()} />}

        {!libQuery.isPending && !libQuery.isError && filtered.length === 0 && (
          <div className="mt-16 text-center">
            <FilmSlateIcon size={36} className="mx-auto text-faint" />
            <p className="mt-3 text-[14px] text-muted">
              {items.length === 0 ? "私密片库里还没有影片。点右上角「扫描」读取目录，或点「找资源」直接离线添加。" : "没有符合当前筛选条件的影片。"}
            </p>
          </div>
        )}

        {filtered.length > 0 && (
          <div className={`mt-5 grid gap-4 ${aspect === "landscape"
            ? "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
            : "grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6"}`}>
            {filtered.map((item, idx) => {
              const seen = watched(item.path);
              const img = adultImageSrc(aspect === "portrait" ? (item.thumb || item.cover) : (item.cover || item.thumb));
              return (
                <motion.button key={item.key} type="button" onClick={() => setActiveItem(item)}
                  className="tile group/card text-left"
                  initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ ...spring.soft, delay: Math.min(idx, 18) * 0.02 }}>
                  <div className={`relative overflow-hidden rounded-[12px] bg-surface transition-transform duration-300 group-hover/card:-translate-y-0.5 ${aspect === "landscape" ? "aspect-[16/10]" : "aspect-[2/3]"}`}
                    style={{ boxShadow: "inset 0 0 0 1px var(--line), var(--shadow-lift)" }}>
                    {img
                      ? <img src={img} alt="" loading="lazy" decoding="async" className="thumb absolute inset-0 size-full object-cover" />
                      : <span className="absolute inset-0 grid place-items-center text-faint"><FilmSlateIcon size={28} /></span>}
                    {item.code && (
                      <span className="absolute left-2 top-2 rounded-[6px] bg-black/65 px-1.5 py-0.5 font-mono text-[11px] font-medium text-white backdrop-blur-md">
                        {item.code}
                      </span>
                    )}
                    {(item.file_tags ?? []).length > 0 && (
                      <span className="absolute right-2 top-2 flex gap-1">
                        {(item.file_tags ?? []).slice(0, 2).map(tag => (
                          <span key={tag} className={`rounded-[6px] px-1.5 py-0.5 text-[10.5px] font-medium backdrop-blur-md ${tag === "中字" ? "bg-accent text-accent-ink" : "bg-black/65 text-white"}`}>
                            {tag}
                          </span>
                        ))}
                      </span>
                    )}
                    {seen > 0 && (
                      <span className="absolute inset-x-2 bottom-2 h-[3px] overflow-hidden rounded-full bg-black/40">
                        <span className="block h-full origin-left rounded-full bg-accent" style={{ transform: `scaleX(${Math.min(seen, 1)})` }} />
                      </span>
                    )}
                  </div>
                  <p className="mt-2 line-clamp-2 px-0.5 text-[13px] font-medium leading-snug text-ink" title={item.title || item.name}>
                    {item.title || item.name}
                  </p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 px-0.5 text-[11.5px] text-faint tabular">
                    {item.actors?.[0] && <span className="text-muted">{item.actors[0]}</span>}
                    {item.year ? <span>{item.year}</span> : null}
                    {item.studio && <span className="truncate">{item.studio}</span>}
                  </p>
                </motion.button>
              );
            })}
          </div>
        )}
      </main>

      {activeItem && (
        <AdultDetailSheet item={activeItem} blur={blur} onClose={() => setActiveItem(null)}
          onUpdated={() => void client.invalidateQueries({ queryKey: ["adult-library"] })} />
      )}
      {finderOpen && <AdultResourceSheet defaultDir={defaultDir} blur={blur} onClose={() => setFinderOpen(false)} />}
      {renameOpen && <AdultRenameSheet onClose={() => setRenameOpen(false)} onDone={() => void client.invalidateQueries({ queryKey: ["adult-library"] })} />}
    </div>
  );
}
