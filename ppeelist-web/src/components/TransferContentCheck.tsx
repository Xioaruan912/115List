import { useEffect, useId, useMemo, useRef, useState } from "react";
import { getObj } from "../api/fs";
import { passwordFor } from "../hooks/useDir";
import { getProfileHeaders, getToken } from "../lib/api";
import { formatBytes } from "../lib/format";
import type { TransferItem } from "../lib/operationResults";
import { parent } from "../lib/path";
import { checkTransferContent, contentCheckNames, contentCheckPaths, type ContentCheckResult, type ContentSnapshot } from "../lib/transferContentCheck";
import { useProfiles } from "../stores/profiles";
import { useSession } from "../stores/session";
import { Select } from "./Select";

/** Memory-only guard: only the account and profile that submitted the copy may use this receipt. */
export function contentCheckPrincipal(): string | null {
  const { me, status } = useSession.getState();
  const { activeId, activeLocked, loadFailed } = useProfiles.getState();
  return status === "ready" && me && !activeLocked && !loadFailed
    ? JSON.stringify([me.id, me.username, me.base_path, activeId, getToken(), getProfileHeaders()]) : null;
}

function Side({ title, path, item }: { title: string; path: string; item: ContentSnapshot }) {
  const hashes = Object.entries(item.hashes);
  return (
    <div className="min-w-0 space-y-1 rounded-lg bg-bg p-2.5 text-[12px]">
      <p className="font-semibold">{title}</p>
      <p className="break-all text-muted">{path}</p>
      {item.kind === "file" && item.size !== undefined ? <>
        <p className="tabular">大小：{formatBytes(item.size)}{item.size >= 1024 && <span className="text-muted">（{item.size.toLocaleString()} 字节）</span>}</p>
        {!hashes.length ? <p className="text-muted">没有可用的整文件校验值</p> : (
          <dl className="space-y-1">{hashes.map(([name, value]) => <div key={name}>
            <dt className="text-muted">{name}</dt>
            <dd className="break-all font-mono">{value}</dd>
          </div>)}</dl>
        )}
      </> : <p className="text-muted">{item.kind === "directory" ? "这是目录" : item.kind === "read" ? "未能读取文件信息" : "文件信息未能确认"}</p>}
    </div>
  );
}

function summary(result: ContentCheckResult): string {
  if (result.kind === "matching") return `可用校验值一致：文件大小相同，${result.algorithms.join("、")} 相同。`;
  if (result.kind === "different") return result.reason === "size"
    ? "两端报告的文件大小不同。" : `可用校验值不一致：${result.algorithms.join("、")} 不同。`;
  const hint = { read: "至少一端未能读取文件信息。", metadata: "至少一端的文件名或大小未能确认。", directory: "不核对目录内容。", hash: "两端没有共同可用的整文件校验值，大小相同也不能证明内容一致。" }[result.reason];
  return `无法确认内容一致。${hint}`;
}

export function TransferContentCheck({ src, dst, items, principal }: {
  src: string; dst: string; items: readonly TransferItem[]; principal: string | null;
}) {
  const names = useMemo(() => contentCheckNames(items), [items]);
  const field = useId();
  const [chosen, setChosen] = useState("");
  const [result, setResult] = useState<{ paths: { source: string; target: string }; check: ContentCheckResult } | null>(null);
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  const request = useRef<AbortController | null>(null);
  // Ensure account switches also hide completed comparisons before the next action.
  useSession(s => s.me);
  useSession(s => s.status);
  useProfiles(s => s.activeId);
  useProfiles(s => s.activeLocked);
  useProfiles(s => s.loadFailed);
  const allowed = !stale && principal !== null && principal === contentCheckPrincipal();

  useEffect(() => () => { request.current?.abort(); request.current = null; }, []);
  useEffect(() => {
    if (allowed) return;
    request.current?.abort();
    request.current = null;
    setResult(null);
    setBusy(false);
  }, [allowed]);

  const compare = async (): Promise<void> => {
    const paths = contentCheckPaths(src, dst, chosen);
    if (!paths || !names.includes(chosen) || request.current) return;
    if (!principal || principal !== contentCheckPrincipal()) { setStale(true); return; }
    const controller = new AbortController();
    request.current = controller;
    setResult(null);
    setBusy(true);
    const timer = window.setTimeout(() => controller.abort(), 8_000);
    try {
      // New authorized API reads, never a React Query/cache preview and never
      // an attempt to download from the raw URLs in the responses.
      const [source, target] = await Promise.allSettled([
        getObj(paths.source, passwordFor(parent(paths.source)), controller.signal),
        getObj(paths.target, passwordFor(parent(paths.target)), controller.signal),
      ]);
      if (request.current !== controller) return;
      if (principal !== contentCheckPrincipal()) { setStale(true); return; }
      setResult({ paths, check: checkTransferContent(chosen,
        source.status === "fulfilled" ? source.value : undefined,
        target.status === "fulfilled" ? target.value : undefined) });
    } finally {
      window.clearTimeout(timer);
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  };

  if (!names.length) return null;
  return (
    <details className="mt-3 rounded-lg bg-surface px-3 py-2.5 text-[13px]">
      <summary className="cursor-pointer font-medium">核对源文件和目标文件</summary>
      {allowed ? <div className="mt-2 space-y-2">
        <p className="text-muted">每次核对一个文件，从服务端重新读取元数据。网盘可能使用缓存；不下载文件，也不修改任何内容。</p>
        <label htmlFor={field} className="block font-medium">选择要核对的文件</label>
        <div className="flex flex-wrap items-center gap-2">
          <Select
            id={field}
            label="选择要核对的文件"
            placeholder="请选择"
            value={chosen}
            disabled={busy}
            className="min-w-0 flex-1"
            options={names.map(name => [name, name] as const)}
            onChange={value => { setChosen(value); setResult(null); }}
          />
          <button type="button" className="btn btn-line h-10 shrink-0" disabled={busy || !chosen} onClick={() => void compare()}>
            {busy ? "正在核对…" : result ? "重新核对" : "核对这个文件"}
          </button>
        </div>
        {busy && <p role="status" className="text-muted">正在读取两端文件信息…</p>}
        {result && <>
          <p role="status" className="font-medium">{summary(result.check)}</p>
          <div className="grid grid-cols-2 gap-2">
            <Side title="源文件" path={result.paths.source} item={result.check.source} />
            <Side title="目标文件" path={result.paths.target} item={result.check.target} />
          </div>
          <p className="text-[12px] text-muted">这只是两端报告的元数据，不是下载后逐字节验证。</p>
        </>}
      </div> : <p className="mt-2 text-muted">当前登录或观影档案已变更，不能使用这份回执核对。</p>}
    </details>
  );
}
