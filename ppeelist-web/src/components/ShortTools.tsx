import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { shorts, type ShortItem } from "../api/shorts";
import { toast } from "../stores/toast";

export function usePrivatePrivacy(onLock?: () => void, enabled = true, pref = "shorts-lock") {
  const [incognito, setIncognito] = useState(false);
  const [delay, setDelay] = useState(() => {
    try {
      const n = Number(localStorage.getItem(pref) ?? 60);
      if ((pref==="ppeelist:phone-lock" && n===-1) || [0, 30, 60, 300].includes(n)) return n;
    } catch { /* use default */ }
    return 60;
  });
  const lock = useRef(onLock);
  lock.current = onLock;
  const curtain = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!enabled) return;
    let since = 0, timer = 0;
    const check = () => {
      clearTimeout(timer);
      if (document.hidden) {
        since ||= Date.now();
        if (curtain.current) curtain.current.hidden = false;
        if(delay===-1){lock.current?.();return}
        if (delay) timer = window.setTimeout(() => lock.current?.(), delay * 1000);
      } else {
        if (delay && since && Date.now() - since >= delay * 1000 && lock.current) {
          lock.current();
          return;
        }
        since = 0;
        if (curtain.current) curtain.current.hidden = true;
      }
    };
    check();
    document.addEventListener("visibilitychange", check);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", check); };
  }, [delay, enabled]);
  return {
    incognito, setIncognito, delay,
    changeDelay(n: number) {
      setDelay(n);
      try { localStorage.setItem(pref, String(n)); } catch { /* session only */ }
    },
    curtain: enabled && createPortal(<div ref={curtain} hidden className="fixed inset-0 z-[9999] bg-black" />, document.body),
  };
}

export function folderNames(items: ShortItem[]) {
  return [...new Set(items.flatMap(it => it.folders ?? []))].sort((a,b) => a.localeCompare(b,"zh"));
}

export function FolderEditor({ items, keys, onDone }: { items: ShortItem[]; keys: string[]; onDone: () => void }) {
  const client = useQueryClient();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const selected = new Set(keys);
  const clips = items.filter(it => selected.has(it.key));
  const change = async (folder: string, remove: boolean) => {
    if (!folder || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await shorts.batch(keys, remove ? "folder-remove" : "folder-add", [folder]);
      await client.invalidateQueries({ queryKey: ["shorts-list"] });
      if (result.done !== keys.length) { setError("部分视频已变化，请重新选择"); return; }
      toast.success(remove ? "已移出收藏夹" : "已加入收藏夹");
      onDone();
    } catch { setError("未能更新收藏夹，请重试"); }
    finally { setBusy(false); }
  };
  return <div className="space-y-2">
    <form className="flex gap-2" onSubmit={event => { event.preventDefault(); void change(name.trim(), false); }}>
      <input className="min-w-0 flex-1 rounded-xl border border-current/20 bg-transparent px-3 py-2" aria-label="新收藏夹名称"
        maxLength={32} placeholder="新收藏夹名称" value={name} onChange={e => setName(e.target.value)} />
      <button disabled={busy || !name.trim()} className="btn btn-primary min-h-11">加入</button>
    </form>
    {error && <p role="alert">{error}</p>}
    {folderNames(items).map(folder => {
      const included = clips.length > 0 && clips.every(it => it.folders?.includes(folder));
      return <button type="button" key={folder} disabled={busy} className="flex min-h-11 w-full items-center justify-between gap-3 rounded-xl border border-current/15 px-3"
        onClick={() => void change(folder, included)}>
        <span className="truncate">{folder}</span><span className="shrink-0 text-sm">{included ? "移出" : "加入"}</span>
      </button>;
    })}
  </div>;
}
