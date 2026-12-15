import { ArrowDownIcon, ArrowUpIcon, XIcon } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { formatShortTitle, type ShortItem } from "../api/shorts";
import { FolderEditor } from "./ShortTools";

export function ShortQueue({ clips, library, index, close, choose, update, lock, secure }: {
  clips: ShortItem[]; library: ShortItem[]; index: number; close: () => void;
  choose: (index: number) => void; update: (clips: ShortItem[]) => void;
  lock: () => void; secure?: () => void;
}) {
  const [folders, setFolders] = useState(false);
  const [undo, setUndo] = useState<ShortItem[] | null>(null);
  const [page, setPage] = useState(Math.floor(index / 40));
  const selected = useRef<HTMLButtonElement>(null);
  const start = Math.min(page, Math.floor((clips.length - 1) / 40)) * 40;
  useEffect(() => { selected.current?.scrollIntoView?.({ block: "nearest" }); }, [folders]);
  const move = (i: number, delta: number) => {
    const next = [...clips];
    const [item] = next.splice(i, 1);
    if (delta) {
      next.splice(i + delta, 0, item);
      setPage(Math.floor((i + delta) / 40));
    }
    setUndo(delta ? null : clips);
    update(next);
  };
  return <div className="absolute inset-0 z-40 flex items-end justify-center bg-black/45 sm:justify-end" onClick={close}>
    <section className="flex max-h-[85%] w-full max-w-md flex-col gap-3 rounded-t-3xl bg-[#171719] p-4 pb-[max(1rem,env(safe-area-inset-bottom))] text-white sm:m-4 sm:rounded-3xl" onClick={e => e.stopPropagation()}>
      <div className="flex items-center gap-2">
        <button autoFocus className="min-h-10 flex-1 text-left font-semibold" onClick={() => setFolders(false)}>播放队列 · {clips.length}</button>
        <button className={`h-10 rounded-xl px-3 text-sm ${folders ? "bg-accent text-accent-ink" : "bg-white/10"}`} onClick={() => setFolders(!folders)}>收藏夹</button>
        <button className="grid size-10 place-items-center" aria-label="关闭队列" onClick={close}><XIcon size={20} /></button>
      </div>
      {folders ? <div className="overflow-y-auto">
        <p className="mb-3 truncate text-sm text-white/80">{formatShortTitle(clips[index])}</p>
        <FolderEditor items={library} keys={[clips[index].key]} onDone={() => setFolders(false)} />
      </div> : <>
        <div className="min-h-0 overflow-y-auto overscroll-contain">
          {clips.slice(start,start+40).map((clip,n) => {
            const i = n + start;
            return <div key={clip.key} className={`flex items-center rounded-xl px-1 ${i === index ? "bg-white/10 text-accent" : ""}`}>
              <button className="h-12 min-w-0 flex-1 truncate px-2 text-left text-sm" ref={i === index ? selected : null}
                aria-current={i === index} onClick={() => choose(i)}>{i+1}　{formatShortTitle(clip)}</button>
              <button className="grid size-11 place-items-center disabled:opacity-25" disabled={!i} aria-label={`上移第${i+1}条`} onClick={() => move(i,-1)}><ArrowUpIcon /></button>
              <button className="grid size-11 place-items-center disabled:opacity-25" disabled={i === clips.length-1} aria-label={`下移第${i+1}条`} onClick={() => move(i,1)}><ArrowDownIcon /></button>
              <button className="grid size-11 place-items-center disabled:opacity-25" disabled={i === index} aria-label={`移出队列第${i+1}条`} onClick={() => move(i,0)}><XIcon /></button>
            </div>;
          })}
        </div>
        {undo && <button type="button" className="min-h-10 rounded-xl bg-white/10 text-sm text-accent"
          onClick={() => { update(undo); setUndo(null); }}>已移出队列 · 撤销</button>}
        {clips.length > 40 && <div className="flex justify-between text-sm">
          <button disabled={!start} onClick={() => setPage(start/40-1)}>上一页</button>
          <button onClick={() => { setPage(Math.floor(index/40)); requestAnimationFrame(() => selected.current?.scrollIntoView?.({block:"center"})); }}>定位当前</button>
          <button disabled={start+40 >= clips.length} onClick={() => setPage(start/40+1)}>下一页</button>
        </div>}
        <div className="flex gap-2">
          <button className="h-11 flex-1 rounded-xl bg-white/10 text-sm" onClick={lock}>防误触锁屏</button>
          {secure && <button className="h-11 flex-1 rounded-xl bg-white/10 text-sm" onClick={secure}>立即上锁</button>}
        </div>
      </>}
    </section>
  </div>;
}
