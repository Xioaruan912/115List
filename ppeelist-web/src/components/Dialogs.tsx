import { CaretRightIcon, CopyIcon, FolderSimpleIcon, HouseIcon, LockIcon } from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link } from "wouter";
import * as auth from "../api/auth";
import * as fs from "../api/fs";
import { needsPassword, passwordFor, rememberPassword } from "../hooks/useDir";
import * as actions from "../lib/actions";
import { ApiError } from "../lib/api";
import { formatBytes } from "../lib/format";
import { kindOf } from "../lib/kind";
import { absolute, copyText, downloadUrl } from "../lib/links";
import { spring } from "../lib/motion";
import { deleteSummary, transferStatusLabels, transferSummary, type DeleteResult, type TransferResult, type TransferStatus } from "../lib/operationResults";
import { encodePath, extname, join, normalize, segments } from "../lib/path";
import { checkTransferDestination } from "../lib/transferDestination";
import { useSession } from "../stores/session";
import { toast, useToasts } from "../stores/toast";
import { readDirectorySelection, useUi, type Dialog } from "../stores/ui";
import type { Obj } from "../lib/types";
import { KindIcon } from "./KindIcon";
import { Sheet } from "./Sheet";
import { ErrorState } from "./ErrorState";
import { contentCheckPrincipal, TransferContentCheck } from "./TransferContentCheck";

// The sheets below load when first opened: most visits open none of them.
const DeviceList = lazy(() => import("./Devices").then(m => ({ default: m.DeviceList })));
const PosterPicker = lazy(() => import("./PosterPicker").then(m => ({ default: m.PosterPicker })));
const ResourceFinder = lazy(() => import("./ResourceFinder").then(m => ({ default: m.ResourceFinder })));
const Share115Dialog = lazy(() => import("./Share115").then(m => ({ default: m.Share115Dialog })));
const SubtitleSearch = lazy(() => import("./SubtitleSearch").then(m => ({ default: m.SubtitleSearch })));
const TmdbRename = lazy(() => import("./TmdbRename").then(m => ({ default: m.TmdbRename })));
const ShareDialog = lazy(() => import("./Share").then(m => ({ default: m.ShareDialog })));
const SharesDialog = lazy(() => import("./Share").then(m => ({ default: m.SharesDialog })));
import { Select } from "./Select";

function useBusy() {
  const [busy, setBusy] = useState(false);
  const run = async (task: () => Promise<boolean | void>): Promise<boolean> => {
    setBusy(true);
    try { return (await task()) !== false; } finally { setBusy(false); }
  };
  return [busy, run] as const;
}

function NameDialog({ title, initial, select, action, onSubmit, onClose }: {
  title: string;
  initial: string;
  select: [number, number];
  action: string;
  onSubmit: (name: string) => Promise<boolean>;
  onClose: () => void;
}) {
  const [name, setName] = useState(initial);
  const [busy, run] = useBusy();
  const invalid = !name.trim() || /[/\\]/.test(name);
  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (invalid) return;
    if (await run(() => onSubmit(name.trim()))) onClose();
  };
  return (
    <Sheet open onClose={onClose} title={title}
      footer={<><button className="btn btn-ghost" onClick={onClose}>取消</button><button className="btn btn-primary" form="name-form" disabled={invalid || busy}>{busy ? "处理中…" : action}</button></>}>
      <form id="name-form" onSubmit={submit}>
        <label className="label" htmlFor="name-input">名称</label>
        <input id="name-input" className="field" value={name} autoFocus spellCheck={false}
          onFocus={event => event.currentTarget.setSelectionRange(...select)}
          onChange={event => setName(event.target.value)} />
        <p className={`mt-2 text-[12.5px] ${/[/\\]/.test(name) ? "text-danger" : "text-faint"}`}>名称里不能有 / 或 \</p>
      </form>
    </Sheet>
  );
}

function DeleteDialog({ dir, names, onClose }: { dir: string; names: string[]; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<DeleteResult | null>(null);
  const submitted = useRef(false);
  const resultText = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (result) resultText.current?.focus({ preventScroll: true }); }, [result]);
  async function confirm() {
    if (submitted.current) return;
    submitted.current = true;
    setBusy(true);
    try { setResult(await actions.remove(dir, names, false)); }
    finally { setBusy(false); }
  }
  return (
    <Sheet open onClose={() => { if (!busy) onClose(); }} title={result ? "删除结果" : names.length === 1 ? "删除这一项？" : `删除这 ${names.length} 项？`}
      footer={result ? <button type="button" className="btn btn-line" onClick={onClose}>完成</button> :
        <><button type="button" className="btn btn-ghost" autoFocus disabled={busy} onClick={onClose}>取消</button>
          <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void confirm()}>{busy ? "正在核对…" : "删除"}</button></>}>
      {busy && <p role="status" className="mb-3 text-[13px] text-muted">请求已发出。请勿重复操作。</p>}
      {result ? <>
        <p ref={resultText} tabIndex={-1} role="status" className="text-[14px] text-ink outline-none">{deleteSummary(result)}</p>
        {result.kind === "checked" && <div className="mt-3 space-y-2">
          {([["absent", "目录列表中未见"], ["present", "核对时仍可见"], ["unchecked", "未能核对"]] as const).map(([status, label]) => {
            const items = result.names[status];
            if (!items.length) return null;
            return <details key={status} className="rounded-lg bg-surface px-3 py-2 text-[13px]">
              <summary className="cursor-pointer">{label}（{items.length}）</summary>
              <ul className="mt-2 space-y-1">{items.map((name, index) => <li key={index} className="break-all">{name}</li>)}</ul>
            </details>;
          })}
        </div>}
      </> : <>
        <ul className="flex flex-col gap-1.5">
          {names.slice(0, 6).map((name, index) => (
            <motion.li key={name} className="truncate rounded-lg bg-surface px-3 py-2 text-[13.5px]" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ ...spring.snappy, delay: index * 0.03 }}>{name}</motion.li>
          ))}
          {names.length > 6 && <li className="px-3 text-muted">以及另外 {names.length - 6} 项</li>}
        </ul>
        <p className="mt-4 text-[13px] text-muted">网盘存储通常会把它们放进回收站；本地存储会直接删除。</p>
      </>}
    </Sheet>
  );
}

export function FolderPicker({ start, value, onChange, fetcher, cacheKey = "dirs" }: {
  start: string;
  value: string;
  onChange: (path: string) => void;
  fetcher?: (path: string) => Promise<{ name: string; modified: string }[]>;
  cacheKey?: string;
}) {
  const client = useQueryClient();
  const dirs = useQuery({
    queryKey: [cacheKey, value],
    queryFn: () => (fetcher ? fetcher(value) : fs.dirs(value, passwordFor(value))),
    staleTime: 20_000,
    retry: (count, error) => !needsPassword(error) && !(error instanceof ApiError && error.code < 500) && count < 1,
  });
  const [pwd, setPwd] = useState("");
  const [tried, setTried] = useState(false);
  const parts = segments(value);
  useEffect(() => { onChange(start); }, [start]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setPwd(""); setTried(false); }, [value]);

  const unlock = (event: FormEvent): void => {
    event.preventDefault();
    if (!pwd) return;
    rememberPassword(value, pwd);
    setTried(true);
    void client.resetQueries({ queryKey: ["dirs", value] });
  };

  return (
    <div className="overflow-hidden rounded-[var(--radius-tile)] hairline">
      <div className="flex items-center gap-0.5 overflow-x-auto border-b border-line bg-surface px-2 py-1.5 text-[13px] [scrollbar-width:none]">
        <button className="icon-btn size-7 shrink-0" onClick={() => onChange("/")} aria-label="根目录"><HouseIcon size={14} /></button>
        {parts.map((part, index) => (
          <span key={index} className="flex shrink-0 items-center">
            <CaretRightIcon size={10} className="text-faint" />
            <button className={`rounded-md px-1.5 py-0.5 ${index === parts.length - 1 ? "font-medium" : "text-muted hover:text-ink"}`}
              onClick={() => onChange("/" + parts.slice(0, index + 1).join("/"))}>{part}</button>
          </span>
        ))}
      </div>
      <div className="relative h-[280px] overflow-hidden">
        <AnimatePresence initial={false} mode="popLayout">
          <motion.ul key={value} className="absolute inset-0 overflow-y-auto p-1.5"
            initial={{ opacity: 0, x: 30 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -30 }} transition={spring.snappy}>
            {dirs.isPending && Array.from({ length: 5 }, (_, i) => <li key={i} className="skeleton my-1 h-9 rounded-lg" />)}
            {dirs.isError && needsPassword(dirs.error) && (
              <li className="p-3">
                <form onSubmit={unlock} className="flex flex-col gap-3 rounded-xl bg-surface p-4 hairline">
                  <div className="flex items-start gap-2.5">
                    <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-bg text-accent-text hairline">
                      <LockIcon size={16} weight="duotone" />
                    </span>
                    <div className="min-w-0">
                      <p className="text-[13.5px] font-medium">「{parts[parts.length - 1] || "/"}」设了访问密码</p>
                      <p className="mt-0.5 text-[12px] leading-relaxed text-muted">输入密码可继续浏览子目录；如果要直接选当前目录，点下方确认即可。</p>
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <input
                      className="field h-9 text-[13.5px]"
                      type="password"
                      value={pwd}
                      onChange={e => setPwd(e.target.value)}
                      placeholder="输入文件夹密码"
                      autoFocus
                    />
                    <button type="submit" className="btn btn-primary h-9 shrink-0 px-3.5 text-[13px]" disabled={!pwd}>解锁</button>
                  </div>
                  {tried && <p className="text-[12px] text-danger">密码不对，请再试一次。</p>}
                </form>
              </li>
            )}
            {dirs.isError && !needsPassword(dirs.error) && <li><ErrorState compact error={dirs.error} onRetry={() => dirs.refetch()} /></li>}
            {dirs.data?.length === 0 && <li className="p-3 text-muted">没有子文件夹</li>}
            {dirs.data?.map((dir, index) => (
              <li key={dir.name}>
                <button className="enter flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-left hover:bg-[var(--hover)]" style={{ "--i": index } as React.CSSProperties}
                  onClick={() => onChange(join(value, dir.name))}>
                  <FolderSimpleIcon size={17} weight="duotone" className="shrink-0 text-accent-text" />
                  <span className="truncate">{dir.name}</span>
                </button>
              </li>
            ))}
          </motion.ul>
        </AnimatePresence>
      </div>
    </div>
  );
}

function TransferDialog({ mode, dir, names, onClose }: { mode: "move" | "copy"; dir: string; names: string[]; onClose: () => void }) {
  const [target, setTarget] = useState(dir);
  const [conflict, setConflict] = useState<"skip" | "overwrite">("skip");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<TransferResult | null>(null);
  const submitted = useRef(false);
  const compareAs = useRef<string | null>(null);
  const resultText = useRef<HTMLParagraphElement>(null);
  const activeScope = useUi(state => state.directorySelection);
  const [openedScope] = useState(() => readDirectorySelection(dir)?.scope ?? null);
  // Observe the same read as the picker without sending another request.
  const targetRead = useQuery({ queryKey: ["dirs", target], queryFn: () => fs.dirs(target, passwordFor(target)), enabled: false });
  useEffect(() => { if (result) resultText.current?.focus({ preventScroll: true }); }, [result]);
  const same = normalize(target) === normalize(dir);
  const label = mode === "move" ? "移动" : "复制";
  const decision = checkTransferDestination(dir, target, names, openedScope, readDirectorySelection(dir, activeScope)?.scope ?? null);
  const targetReadable = targetRead.isSuccess && !targetRead.isFetching && (targetRead.data === null || Array.isArray(targetRead.data));
  const currentReceipt = !!compareAs.current && compareAs.current === contentCheckPrincipal();
  const canOpenTarget = !same && targetReadable && currentReceipt &&
    (result?.kind === "receipt"
      ? result.items.some(item => item.status === "completed" || item.status === "queued")
      : result?.kind === "unknown" && result.taskIds.length > 0);
  async function confirm() {
    if (submitted.current || checkTransferDestination(dir, target, names, openedScope, readDirectorySelection(dir)?.scope ?? null).kind !== "allowed") return;
    submitted.current = true;
    compareAs.current = contentCheckPrincipal();
    setBusy(true);
    try {
      setResult(await actions.transfer(mode, dir, target, names, conflict === "overwrite" ? { overwrite: true } : { skip_existing: true }, false));
    } finally { setBusy(false); }
  }
  return (
    <Sheet open onClose={() => { if (!busy) onClose(); }} width={520} title={result ? `${label}结果` : `${label} ${names.length === 1 ? names[0] : `${names.length} 项`}`}
      footer={result ? <>
        {currentReceipt && result.taskIds.length > 0 && <button type="button" className="btn btn-line" onClick={() => {
          if (!compareAs.current || compareAs.current !== contentCheckPrincipal()) return;
          onClose();
          useUi.getState().openTransferTasks(mode, result.taskIds);
        }}>查看传输</button>}
        <button type="button" className="btn btn-ghost" onClick={onClose}>完成</button>
      </> : <><button type="button" className="btn btn-ghost" disabled={busy} onClick={onClose}>取消</button>
        <button type="button" className="btn btn-primary" disabled={decision.kind !== "allowed" || busy} onClick={() => void confirm()}>
          {busy ? "正在等待结果…" : decision.kind === "same-directory" ? "选择其他文件夹" : `${label}到这里`}
        </button></>}>
      {result ? <>
        <p ref={resultText} tabIndex={-1} role="status" className="break-words text-[14px] outline-none">{transferSummary(result, names.length)}</p>
        {canOpenTarget && <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px]">
          <Link href={encodePath(target)} className="btn btn-line px-2.5" onClick={event => {
            if (!compareAs.current || compareAs.current !== contentCheckPrincipal()) { event.preventDefault(); return; }
            if (event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) onClose();
          }}>打开目标目录</Link>
          <span className="break-all text-muted">{target}</span>
        </div>}
        {(result.kind === "receipt" ? result.items.some(item => item.status === "uncertain") : result.kind === "unknown") &&
          <p className="mt-2 text-[13px] text-muted">重新操作前，请核对源目录、目标目录和服务器任务。</p>}
        {result.kind === "receipt" && <div className="mt-3 space-y-2">
          {(Object.keys(transferStatusLabels) as TransferStatus[]).map(status => {
            const items = result.items.filter(item => item.status === status);
            if (!items.length) return null;
            return <details key={status} className="rounded-lg bg-surface px-3 py-2 text-[13px]">
              <summary className="cursor-pointer">{transferStatusLabels[status]}（{items.length}）</summary>
              <ul className="mt-2 space-y-1">{items.map((item, index) => <li key={index} className="break-all">
                {item.name}{item.task_id && <span className="block text-muted">任务编号：{item.task_id}</span>}
              </li>)}</ul>
            </details>;
          })}
        </div>}
        {mode === "copy" && result.kind === "receipt" && <TransferContentCheck src={dir} dst={target} items={result.items} principal={compareAs.current} />}
        {result.kind === "unknown" && result.taskIds.length > 0 && <p className="mt-3 break-all text-[13px] text-muted">任务编号：{result.taskIds.join("、")}</p>}
      </> : <fieldset disabled={busy} className="min-w-0">
      {decision.kind === "inside-folder" && <p role="status" className="mb-2 break-all text-[13px] text-danger">
        不能把「{decision.name}」{label}到自身或子文件夹。请选择其他目标文件夹。
      </p>}
      {decision.kind === "source-unavailable" && <p role="status" className="mb-2 text-[13px] text-danger">
        无法核对源目录中的选择，可能已变化。请关闭此窗口，刷新源目录后再选。
      </p>}
      {decision.kind === "allowed" && !targetReadable && <p role="status" className="mb-2 text-[13px] text-muted">
        {targetRead.isError ? "未能读取目标目录。若继续提交，先由服务器核对目标；现在不能确认可访问。" : "目标目录的读取尚未确认。"}
      </p>}
      <FolderPicker start={dir} value={target} onChange={setTarget} />
      <div className="mt-4 flex items-center gap-3 text-[13px]">
        <span className="text-muted">遇到同名</span>
        {(["skip", "overwrite"] as const).map(option => (
          <button key={option} className={`relative rounded-lg px-2.5 py-1 ${conflict === option ? "text-ink" : "text-muted"}`} onClick={() => setConflict(option)}>
            {conflict === option && <motion.span layoutId="conflict" className="absolute inset-0 rounded-lg bg-surface hairline" transition={spring.snappy} />}
            <span className="relative">{option === "skip" ? "跳过" : "覆盖"}</span>
          </button>
        ))}
      </div>
      </fieldset>}
    </Sheet>
  );
}

function DecompressDialog({ dir, obj, innerPath, archivePass, onClose }: { dir: string; obj: Obj; innerPath: string; archivePass: string; onClose: () => void }) {
  const [target, setTarget] = useState(dir);
  const [intoNewDir, setIntoNewDir] = useState(true);
  const [overwrite, setOverwrite] = useState(false);
  const [busy, run] = useBusy();
  return (
    <Sheet open onClose={onClose} width={520} title={`解压 ${innerPath === "/" ? obj.name : `${obj.name} 里的 ${innerPath}`}`}
      footer={<><button className="btn btn-ghost" onClick={onClose}>取消</button>
        <button className="btn btn-primary" disabled={busy} onClick={() => void run(async () => {
          try {
            await fs.decompress(dir, target, [obj.name], { archivePass, innerPath, intoNewDir, overwrite });
            useToasts.getState().push({ tone: "success", title: "已开始解压", detail: `解压到 ${target}，在服务器任务里看进度`, action: { label: "查看", run: () => useUi.getState().setUploads(true) } });
            onClose();
          } catch (error) { toast.error("解压失败", error); return false; }
        })}>解压到这里</button></>}>
      <FolderPicker start={dir} value={target} onChange={setTarget} />
      <div className="mt-4 flex flex-col gap-1">
        {([["放进以压缩包命名的新文件夹", intoNewDir, setIntoNewDir], ["覆盖同名文件", overwrite, setOverwrite]] as const).map(([label, on, set]) => (
          <button key={label} type="button" className="flex items-center justify-between rounded-xl px-3 py-2.5 text-left text-[13.5px] hover:bg-[var(--hover)]" onClick={() => set(!on)}>
            {label}<span role="switch" aria-checked={on} className="switch" />
          </button>
        ))}
      </div>
    </Sheet>
  );
}

function Row({ label, children, copy }: { label: string; children: ReactNode; copy?: string }) {
  return (
    <div className="grid grid-cols-[88px_minmax(0,1fr)_auto] items-start gap-3 border-b border-line py-2.5 last:border-0">
      <dt className="text-[13px] text-muted">{label}</dt>
      <dd className="break-all text-[13.5px] tabular">{children}</dd>
      {copy ? <button className="icon-btn size-7" aria-label={`复制${label}`} onClick={() => void copyText(copy).then(() => toast.success("已复制"))}><CopyIcon size={14} /></button> : <span />}
    </div>
  );
}

function InfoDialog({ dir, obj, onClose }: { dir: string; obj: import("../lib/types").Obj; onClose: () => void }) {
  const path = join(dir, obj.name);
  const detail = useQuery({ queryKey: ["get", path], queryFn: () => fs.getObj(path, passwordFor(dir)), staleTime: 30_000 });
  const data = detail.data ?? obj;
  const link = obj.is_dir ? "" : absolute(downloadUrl(path, data));
  const hashes = useMemo(() => {
    try { return Object.entries(JSON.parse(data.hashinfo || "{}") as Record<string, string>); } catch { return []; }
  }, [data.hashinfo]);
  return (
    <Sheet open onClose={onClose} width={560} title={
      <span className="flex items-center gap-2"><KindIcon kind={kindOf(obj)} size={18} weight="duotone" className="text-accent-text" />属性</span>
    }>
      <dl>
        <Row label="名称" copy={obj.name}>{obj.name}</Row>
        <Row label="路径" copy={path}>{path}</Row>
        {!obj.is_dir && <Row label="大小">{formatBytes(obj.size, 2)} <span className="text-faint">({obj.size.toLocaleString()} B)</span></Row>}
        <Row label="修改时间">{new Date(obj.modified).toLocaleString()}</Row>
        {obj.created && new Date(obj.created).getFullYear() > 1980 && <Row label="创建时间">{new Date(obj.created).toLocaleString()}</Row>}
        {detail.data?.provider && <Row label="存储">{detail.data.provider}</Row>}
        {hashes.map(([name, value]) => <Row key={name} label={name.toUpperCase()} copy={value}><span className="font-mono text-[12px]">{value}</span></Row>)}
        {link && <Row label="下载链接" copy={link}><span className="font-mono text-[12px]">{link}</span></Row>}
        {detail.data?.raw_url && <Row label="直链" copy={detail.data.raw_url}><span className="line-clamp-3 font-mono text-[12px]">{detail.data.raw_url}</span></Row>}
      </dl>
    </Sheet>
  );
}

export function OfflineDialog({ dir, onClose }: { dir: string; onClose: () => void }) {
  const tools = useQuery({ queryKey: ["offline-tools", dir], queryFn: () => fs.offlineTools(dir), staleTime: 300_000 });
  const [urls, setUrls] = useState("");
  const [tool, setTool] = useState("");
  const [policy, setPolicy] = useState("delete_on_upload_succeed");
  const [busy, run] = useBusy();
  const inFlight = useRef(false);
  const [result, setResult] = useState<{ receipt?: fs.OfflineBatchReceipt; state: "receipt" | "legacy" | "unknown" } | null>(null);
  useEffect(() => {
    if (!tool && tools.data?.length) setTool(tools.data.find(name => fs.nativeOfflineTools.includes(name)) ?? tools.data[0]);
  }, [tools.data, tool]);
  const native = fs.nativeOfflineTools.includes(tool);
  const list = urls.split("\n").map(line => line.trim()).filter(Boolean);
  const send = async (): Promise<void> => {
    if (!list.length || !tool || inFlight.current || result) return;
    inFlight.current = true;
    try {
      await run(async () => {
        try {
          const out = await fs.offlineDownload(dir, list, tool, policy, true);
          setResult({ state: out?.receipt ? "receipt" : "legacy", receipt: out?.receipt });
        } catch (error) {
          // Binding/authorization errors happen before the server submits any links.
          if (error instanceof ApiError && [400, 401, 403, 423].includes(error.code)) toast.error("未提交，请检查设置或权限", error);
          else setResult({ state: "unknown" });
        }
      });
    } finally {
      inFlight.current = false;
    }
  };
  if (result) {
    const r = result.receipt;
    return <Sheet open onClose={onClose} width={540} title="离线提交回执"
      footer={<button type="button" className="btn btn-primary" onClick={onClose}>关闭</button>}>
      <div role="status" className="space-y-2">
        {r ? <>
          <p className="font-semibold">已受理 {r.accepted} 条，结果未确认 {r.unconfirmed} 条，未尝试 {r.not_attempted} 条</p>
          {r.share_links > 0 && <p className="text-muted">{r.share_links} 条 115 分享包含 {r.share_items} 个源条目；不能确认已写入目标。</p>}
          {r.tasks > 0 && <p className="text-muted">已创建 {r.tasks} 个离线任务，不代表下载完成。</p>}
        </> : <p className="font-semibold">{result.state === "legacy" ? "服务端未提供逐条回执，不能确认哪些链接已写入。" : "没有收到回执，不能确认本批结果。"}</p>}
        <p className="text-muted">请检查目标目录「{dir}」和任务列表，不要重复提交整批。</p>
      </div>
    </Sheet>;
  }
  const close = () => { if (!inFlight.current) onClose(); };
  return (
    <Sheet open onClose={close} width={540} title="离线下载"
      footer={<><button className="btn btn-ghost" disabled={busy} onClick={close}>取消</button>
        <button className="btn btn-primary" disabled={!list.length || !tool || busy} onClick={() => void send()}>{busy ? "提交中…" : "添加"}</button></>}>
      <label className="label" htmlFor="offline-urls">链接，每行一个</label>
      <textarea id="offline-urls" className="field font-mono text-[12.5px]" rows={5} value={urls} onChange={event => setUrls(event.target.value)} autoFocus placeholder="magnet:?xt=… 或 https://…" />
      <p className="mt-2 text-[12px] text-faint">115 分享链接会直接转存到当前文件夹，不需要下载。</p>
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <label>
          <span className="label">工具</span>
          <Select label="工具" value={tool} options={(tools.data ?? []).map(name => [name, name] as const)} onChange={setTool} />
        </label>
        <label className={native ? "opacity-50" : ""}>
          <span className="label">临时文件</span>
          <Select label="临时文件" value={policy} disabled={native} onChange={setPolicy}
            options={[["delete_on_upload_succeed", "上传成功后删除"], ["delete_on_upload_failed", "上传失败后删除"], ["delete_never", "保留"], ["delete_always", "总是删除"]] as const} />
        </label>
      </div>
      <p className="mt-3 text-[12.5px] text-faint">保存到 {dir}{native && `，由 ${tool} 在网盘里直接下载，不经过服务器`}</p>
    </Sheet>
  );
}

function AccountDialog({ onClose }: { onClose: () => void }) {
  const me = useSession(state => state.me);
  const [username, setUsername] = useState(me?.username ?? "");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, run] = useBusy();
  const mismatch = password !== confirm;
  return (
    <Sheet open onClose={onClose} title="账户资料" width={560}
      footer={<><button className="btn btn-ghost" onClick={onClose}>取消</button>
        <button className="btn btn-primary" disabled={busy || mismatch || !username.trim()} onClick={() => void run(async () => {
          try {
            await auth.updateMe({ username: username.trim(), password });
            toast.success("已保存", password ? "请用新密码重新登录" : undefined);
            onClose();
            if (password) await useSession.getState().signOut();
            else await useSession.getState().boot();
          } catch (error) { toast.error("保存失败", error); return false; }
        })}>保存</button></>}>
      <div className="flex flex-col gap-4">
        <label><span className="label">用户名</span><input className="field" value={username} onChange={event => setUsername(event.target.value)} /></label>
        <label><span className="label">新密码</span><input className="field" type="password" autoComplete="new-password" value={password} onChange={event => setPassword(event.target.value)} />
          <span className="mt-1.5 block text-[12.5px] text-faint">留空则不修改密码</span></label>
        {password && <label><span className="label">确认新密码</span><input className="field" type="password" autoComplete="new-password" value={confirm} onChange={event => setConfirm(event.target.value)} />
          {mismatch && confirm && <span className="mt-1.5 block text-[12.5px] text-danger">两次输入不一致</span>}</label>}
        <div className="mt-2 border-t border-line pt-5"><DeviceList /></div>
      </div>
    </Sheet>
  );
}

export function Dialogs() {
  const dialog = useUi(state => state.dialog);
  const close = useUi(state => state.closeDialog);
  return <AnimatePresence>{dialog && <Suspense key={dialog.kind} fallback={null}><DialogFor dialog={dialog} onClose={close} /></Suspense>}</AnimatePresence>;
}

function DialogFor({ dialog, onClose }: { dialog: Dialog; onClose: () => void }) {
  switch (dialog.kind) {
    case "mkdir":
      return <NameDialog title="新建文件夹" initial="新建文件夹" select={[0, 5]} action="新建" onClose={onClose} onSubmit={name => actions.mkdir(dialog.dir, name)} />;
    case "rename": {
      const name = dialog.obj.name;
      const ext = dialog.obj.is_dir ? "" : extname(name);
      return <NameDialog title="重命名" initial={name} select={[0, ext ? name.length - ext.length - 1 : name.length]} action="重命名" onClose={onClose}
        onSubmit={next => next === name ? Promise.resolve(true) : actions.rename(dialog.dir, dialog.obj, next)} />;
    }
    case "delete":
      return <DeleteDialog dir={dialog.dir} names={dialog.names} onClose={onClose} />;
    case "transfer":
      return <TransferDialog mode={dialog.mode} dir={dialog.dir} names={dialog.names} onClose={onClose} />;
    case "info":
      return <InfoDialog dir={dialog.dir} obj={dialog.obj} onClose={onClose} />;
    case "offline":
      return <OfflineDialog dir={dialog.dir} onClose={onClose} />;
    case "share115":
      return <Share115Dialog dir={dialog.dir} onClose={onClose} />;
    case "subtitle-search":
      return <SubtitleSearch path={dialog.path} isDir={dialog.isDir} title={dialog.title} onClose={onClose} />;
    case "share":
      return <ShareDialog dir={dialog.dir} names={dialog.names} onClose={onClose} />;
    case "poster":
      return <PosterPicker name={dialog.name} dir={dialog.dir} then={dialog.then} onClose={onClose} />;
    case "tmdb-rename":
      return <TmdbRename targets={dialog.targets} onClose={onClose} />;
    case "shares":
      return <SharesDialog onClose={onClose} />;
    case "account":
      return <AccountDialog onClose={onClose} />;
    case "resources": {
      const key = `${dialog.kind}:${dialog.query ?? ""}:${dialog.base ?? ""}:${dialog.folder ?? ""}:${dialog.items?.length ?? 0}`;
      return <ResourceFinder key={key} initialQuery={dialog.query} initialItems={dialog.items} base={dialog.base} folder={dialog.folder} onClose={onClose} />;
    }
    case "decompress":
      return <DecompressDialog dir={dialog.dir} obj={dialog.obj} innerPath={dialog.innerPath} archivePass={dialog.archivePass} onClose={onClose} />;
  }
}

