import { ArrowDownIcon, ArrowUpIcon, DotsSixVerticalIcon, FolderIcon, ListPlusIcon, PlayIcon, XIcon } from "@phosphor-icons/react";
import { createContext, useContext, useState, useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { shiftItem } from "../player/devices/phone/private/policy";
import { adult, adultImageSrc, type AdultItem } from "../api/adult";
import { formatClock } from "../lib/progress";
import { isInProgress } from "../lib/privatePlayback";
import type { NextEpisode } from "./NextUp";

export interface Cinema {
  incognito: boolean;
  autoplay: boolean;
  setAutoplay: (value: boolean) => void;
  queue: AdultItem[];
  change: (items: AdultItem[]) => void;
  current?: AdultItem;
  folders: string[];
  play: (item: AdultItem) => void;
  lock: () => void;
  busy: boolean;
  next?: NextEpisode;
  phone?:{mode:"order"|"shuffle"|"single";select:(mode:"order"|"shuffle"|"single")=>void;previous?:AdultItem};
}
export const PrivateCinema = createContext<Cinema | null>(null);

export function MovieActions({ item }: { item: AdultItem }) {
  const cinema = useContext(PrivateCinema);
  const client = useQueryClient();
  const [edit, setEdit] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!cinema) return null;
  const included = cinema.queue.some(it => it.key === item.key);
  const update = async (folder: string, add: boolean) => {
    if (busy || !folder) return;
    setBusy(true);
    setError("");
    try {
      await adult.folder(item.key, folder, add);
      await client.invalidateQueries({ queryKey: ["adult-library"] });
      setName("");
    } catch { setError("收藏夹更新失败，请重试"); }
    finally { setBusy(false); }
  };
  return <div className="my-3 text-sm">
    <div className="flex gap-2">
      <button type="button" className="flex min-h-11 flex-1 items-center justify-center gap-1 rounded-xl border border-current/20"
        onClick={() => cinema.change(included ? cinema.queue.filter(it => it.key !== item.key) : [...cinema.queue,item])}>
        <ListPlusIcon size={17} />{included ? "移出队列" : "加入队列"}
      </button>
      <button type="button" className="flex min-h-11 flex-1 items-center justify-center gap-1 rounded-xl border border-current/20"
        aria-expanded={edit} onClick={() => setEdit(!edit)}><FolderIcon size={17} />收藏夹{item.folders?.length ? " · " + item.folders.length : ""}</button>
    </div>
    {edit && <div className="mt-3 space-y-2">
      <form className="flex gap-2" onSubmit={e => { e.preventDefault(); void update(name.trim(),true); }}>
        <input maxLength={32} className="min-w-0 flex-1 rounded-xl border border-current/20 bg-transparent px-3 text-base" aria-label="新收藏夹名称" placeholder="新收藏夹名称" value={name} onChange={e => setName(e.target.value)} />
        <button className="btn btn-primary h-11" disabled={!name.trim() || busy}>加入</button>
      </form>
      {error && <p role="alert">{error}</p>}
      {cinema.folders.map(folder => {
        const member = item.folders?.includes(folder);
        return <button type="button" key={folder} className="flex min-h-11 w-full items-center justify-between gap-2 rounded-xl border border-current/15 px-3"
          disabled={busy} onClick={() => void update(folder,!member)}>
          <span className="truncate">{folder}</span><span className="shrink-0">{member ? "移出" : "加入"}</span>
        </button>;
      })}
    </div>}
  </div>;
}

export function MovieQueue({ playing = false }: { playing?: boolean }) {
  const cinema = useContext(PrivateCinema)!;
  const { queue, current } = cinema;
  const [undo,setUndo] = useState<AdultItem[] | null>(null);
  const [query,setQuery]=useState("");
  const [drag,setDrag]=useState(-1);
  const activeRow=useRef<HTMLDivElement>(null);
  const phone=cinema.phone;
  const position=queue.findIndex(it=>it.key===current?.key);
  useEffect(()=>{if(phone && playing && !query)activeRow.current?.scrollIntoView?.({block:"nearest"})},[!!phone,playing,current?.key,query]);
  const move = (index: number, delta: number) => {
    const list = [...queue];
    const [clip] = list.splice(index,1);
    if (delta) list.splice(index+delta,0,clip);
    setUndo(delta ? null : queue);
    cinema.change(list);
  };
  return <>
    {phone && <div className="flex items-center gap-2">
      <input className="h-11 w-0 flex-1 rounded-xl border border-current/20 bg-transparent px-3 text-base" type="search" value={query} onChange={e=>setQuery(e.target.value)} aria-label="搜索播放队列" placeholder="搜索队列"/>
      <select className="h-11 max-w-28 bg-transparent text-sm" aria-label="播放顺序" value={cinema.autoplay?phone.mode:"off"} onChange={e=>e.target.value==="off"?cinema.setAutoplay(false):phone.select(e.target.value as typeof phone.mode)}>
        <option value="off">播完停止</option><option value="order">顺序连播</option><option value="shuffle">随机排列</option><option value="single">单片循环</option>
      </select></div>}
    {!phone && <label className="flex min-h-11 items-center justify-between gap-3 text-sm">
      按队列自动连播<input type="checkbox" className="size-5" checked={cinema.autoplay} onChange={e => cinema.setAutoplay(e.target.checked)} />
    </label>}
    {playing && current && <MovieActions key={current.key} item={current} />}
    {!queue.length && <p className="py-5 text-center text-sm opacity-80">在影片详情里点「加入队列」</p>}
    {phone && query && !!queue.length && !queue.some(it=>[it.name,it.title,it.code].join(" ").toLowerCase().includes(query.trim().toLowerCase())) && <p className="py-6 text-center text-sm">没有匹配的影片</p>}
    {queue.map((it,i) => {
      if(phone && query && ![it.name,it.title,it.code].join(" ").toLowerCase().includes(query.trim().toLowerCase()))return null;
      const active = playing && it.key === current?.key;
      return <div key={it.key} ref={active?activeRow:null} data-queue-row={phone?i:undefined} className={`flex items-center ${drag===i?"bg-accent/15":""} border-b border-current/10 py-1 ${active ? "text-accent" : ""}`}>
        {phone && <button type="button" aria-label={`拖动第${i+1}部排序`} className="h-12 w-11 shrink-0 touch-none text-lg" onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);setDrag(i)}} onPointerMove={e=>{
          if(!e.currentTarget.hasPointerCapture(e.pointerId))return;
          const row=document.elementFromPoint(e.clientX,e.clientY)?.closest<HTMLElement>("[data-queue-row]");
          if(row)setDrag(Number(row.dataset.queueRow));
        }} onPointerCancel={()=>setDrag(-1)} onPointerUp={()=>{if(drag!==i && drag>=0)cinema.change(shiftItem(queue,i,drag));setDrag(-1)}}><DotsSixVerticalIcon size={20} className="mx-auto"/></button>}
        <button type="button" className="flex min-h-12 min-w-0 flex-1 items-center gap-2 text-left" disabled={cinema.busy || active} onClick={() => cinema.play(it)}>
          {phone && !cinema.incognito && (it.thumb||it.cover)?<img className="h-10 w-10 rounded-lg object-cover" loading="lazy" src={adultImageSrc(it.thumb||it.cover)} alt=""/>:<PlayIcon size={15} className="shrink-0" weight="fill" />}
          <span className="min-w-0"><span className="block truncate text-sm">{it.title || it.name}</span>
            <span className="block truncate text-xs opacity-75">{active ? "当前影片" : isInProgress(it) ? "继续 " + formatClock(it.pos!) : it.code || "从头播放"}</span>
          </span>
        </button>
        {phone && position>=0 && i!==position && <button type="button" className="h-11 shrink-0 px-2 text-xs" onClick={()=>{
          cinema.change(shiftItem(queue,i,i<position?position:position+1));phone.select("order")
        }}>下个播</button>}
        {(!phone || position<0 || active) && <><button type="button" className="grid size-11 place-items-center disabled:opacity-30" aria-label={`上移第${i+1}部`} disabled={!i} onClick={() => move(i,-1)}><ArrowUpIcon /></button>
        <button type="button" className="grid size-11 place-items-center disabled:opacity-30" aria-label={`下移第${i+1}部`} disabled={i===queue.length-1} onClick={() => move(i,1)}><ArrowDownIcon /></button></>}
        <button type="button" className="grid size-11 place-items-center" aria-label={`移出队列第${i+1}部`} onClick={() => move(i,0)}><XIcon /></button>
      </div>;
    })}
    {undo && <button type="button" className="min-h-11 w-full text-sm" onClick={() => { cinema.change(undo); setUndo(null); }}>撤销移出</button>}
  </>;
}
