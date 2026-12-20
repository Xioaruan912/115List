import { ArrowDownIcon, CaretLeftIcon, CheckIcon, MagnifyingGlassIcon, SparkleIcon, StarIcon, CaretRightIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { isAdultPath } from "../api/adult";
import { subtitleFit, type SubtitleBatchResult, type EmbeddedSubtitleStream, isMatchingEpisodeFile, matchEpisodeSubtitles, onlineSubtitles, type SubtitleBatchSaved, type SubtitleFile, type SubtitleResult } from "../api/subtitles";
import { hasExplicitPassword, passwordFor, useDir } from "../hooks/useDir";
import * as actions from "../lib/actions";
import { kindOf } from "../lib/kind";
import { basename, join, parent } from "../lib/path";
import { can, Perm } from "../lib/perm";
import { completeSubtitleRevision, preferSubtitle, rememberedSubtitleTrack, rememberSubtitleTrack } from "../lib/subtitles";
import { useSession } from "../stores/session";
import { toast } from "../stores/toast";
import { ErrorState } from "./ErrorState";
import { PrivateCinema } from "./PrivateCinema";
import { Select } from "./Select";
import { Sheet } from "./Sheet";

const collator = new Intl.Collator(["zh-CN", "en"], { numeric: true, sensitivity: "base" });

/**
 * Subtitles from 射手网 for a video or movie/TV folder: matched by the video's
 * file name first (release group, resolution), or by what the person types.
 * Picking one downloads it directly into the video's same directory and names
 * it beside the video without overwriting existing files.
 */
export function SubtitleSearch({
  path,
  isDir = false,
  title,
  onClose,
}: {
  path: string;
  isDir?: boolean;
  title?: string;
  onClose: () => void;
}) {
  const me = useSession(state => state.me);
  const [subDir, setSubDir] = useState<string | null>(null);
  const targetDir = isDir ? (subDir ?? path) : parent(path);
  const rootListing = useDir(path, isDir);
  const activeListing = useDir(targetDir, !isDir || targetDir !== path);
  const listing = isDir && targetDir === path ? rootListing : activeListing;

  const rootItems = rootListing.data?.content ?? [];
  const rootFolders = useMemo(
    () => (isDir ? rootItems.filter(o => o.is_dir && !o.name.startsWith(".")).sort((a, b) => collator.compare(a.name, b.name)) : []),
    [isDir, rootItems],
  );
  const rootHasVideos = useMemo(() => isDir && rootItems.some(o => !o.is_dir && kindOf(o) === "video"), [isDir, rootItems]);

  // If a TV series root folder only contains season subfolders, auto-open the first subfolder.
  useEffect(() => {
    if (!isDir || subDir || rootListing.isPending || rootHasVideos || rootFolders.length === 0) return;
    setSubDir(join(path, rootFolders[0].name));
  }, [isDir, subDir, rootListing.isPending, rootHasVideos, rootFolders, path]);

  const dirItems = listing?.data?.content ?? [];
  const folderVideos = useMemo(() => {
    const list = dirItems.filter(o => !o.is_dir && kindOf(o) === "video");
    const looksLikeEpisodes = list.some(o => /s\d{1,2}[._ -]?e\d{1,4}|第\s*\d+\s*[集话話]/i.test(o.name));
    if (list.length <= 2 && !looksLikeEpisodes) return [...list].sort((a, b) => b.size - a.size);
    return [...list].sort((a, b) => collator.compare(a.name, b.name));
  }, [dirItems]);
  const videos = isDir ? folderVideos : [];
  const seasonVideos = folderVideos;
  const existingSubs = useMemo(
    () => dirItems.filter(o => !o.is_dir && /\.(srt|vtt|ass|ssa|sub|sup|idx)$/i.test(o.name)),
    [dirItems],
  );

  const [pickedVideo, setPickedVideo] = useState("");
  const activeVideoName = isDir
    ? (videos.some(v => v.name === pickedVideo) ? pickedVideo : videos[0]?.name ?? "")
    : basename(path);
  const activePath = isDir ? (activeVideoName ? join(targetDir, activeVideoName) : "") : path;
  const dir = activePath ? parent(activePath) : targetDir;
  const writable = can(me, Perm.Write, listing?.data?.write);

  const [draft, setDraft] = useState("");
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<SubtitleResult | null>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const lastResult = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (chosen) backButton.current?.focus();
    else lastResult.current?.focus();
  }, [chosen]);

  const [saving, setSaving] = useState("");
  const [extractingIdx, setExtractingIdx] = useState<number | null>(null);
  const [batchBusy, setBatchBusy] = useState(false);
  const [autoBusy, setAutoBusy] = useState(false);
  const [replaceExisting, setReplaceExisting] = useState(false);
  const [wholeSeason, setWholeSeason] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const busy = !!saving || extractingIdx !== null || batchBusy || autoBusy;
  const multiple = seasonVideos.length > 1;
  const season = writable && multiple && wholeSeason;
  type Pair={video:string;file:string};
  type Report={id:number;lang:string;replace:boolean;rows:(Pair&{status:string})[]};
  const [report,setReport]=useState<Report|null>(null);
  const showReport=(id:number,lang:string,pairs:Pair[],res:SubtitleBatchResult,replace:boolean,prior?:Report)=>{
    const rows=pairs.map(pair=>({...pair,status:res.saved.some(x=>x.video===pair.video)?"已保存":
      res.errors?.some(x=>x.startsWith(pair.video+":"))?"失败":"已跳过"}));
    setReport({id,lang,replace,rows:prior?prior.rows.map(old=>rows.find(x=>x.video===old.video)??old):rows});
  };
  const changeTarget = () => {
    setReport(null);
    lastResult.current = null;
    setChosen(null);
    setShowAll(false);
    setReplaceExisting(false);
    setDraft("");
    setQuery("");
  };
  const [savedNames, setSavedNames] = useState<Record<string, string>>({});

  useEffect(() => {
    setChosen(null);
  }, [activePath]);

  const statusQuery = useQuery({
    queryKey: ["subtitles-online"],
    queryFn: onlineSubtitles.status,
    staleTime: 10 * 60_000,
    retry: false,
  });
  const tokenMissing = statusQuery.data?.enabled === false;
  const assrtMissing = statusQuery.data?.enabled === true && statusQuery.data?.assrt_enabled === false;
  const searchEnabled = !!statusQuery.data?.enabled && !!activePath;
  const results = useQuery({
    queryKey: ["subtitle-search", activePath, query],
    queryFn: () => onlineSubtitles.search(activePath, passwordFor(dir), query),
    enabled: searchEnabled,
    staleTime: 10 * 60_000,
    retry: false,
  });
  const embeddedQuery = useQuery({
    queryKey: ["subtitle-embedded", activePath],
    queryFn: () => onlineSubtitles.embedded?.(activePath, passwordFor(dir)) ?? Promise.resolve({ streams: [] }),
    enabled: searchEnabled && !season && writable && listing.isSuccess && typeof onlineSubtitles.embedded === "function",
    staleTime: 10 * 60_000,
    retry: false,
  });
  const files = useQuery({
    queryKey: ["subtitle-files", chosen?.id],
    queryFn: () => onlineSubtitles.files(chosen!.id),
    enabled: !!chosen,
    staleTime: 5 * 60_000,
    retry: false,
  });

  const matchedPairs = useMemo(
    () => (seasonVideos.length > 1 && files.data?.items?.length ? matchEpisodeSubtitles(seasonVideos.map(v => v.name), files.data.items, basename(dir)) : []),
    [seasonVideos, files.data, dir],
  );

  const sortedPackFiles = useMemo(() => {
    const raw = files.data?.items ?? [];
    if (!raw.length || !activeVideoName) return raw.map(file => ({ file, matchesEpisode: false }));
    const dirName = basename(dir);
    const tagged = raw.map((file, idx) => ({
      file,
      idx,
      matchesEpisode: isMatchingEpisodeFile(activeVideoName, file.name, dirName),
    }));
    tagged.sort((a, b) => Number(b.matchesEpisode) - Number(a.matchesEpisode) || a.idx - b.idx);
    return tagged;
  }, [files.data, activeVideoName, dir]);

  const privateSession = !!useContext(PrivateCinema);
  const refreshSaved = async (saved: SubtitleBatchSaved[]) => {
    const active = saved.find(entry => entry.video === activeVideoName);
    if (!replaceExisting) {
      if (active) preferSubtitle(active.name);
      return actions.reload(dir, true);
    }
    await actions.reload(dir, true, false, {
      current: () => useSession.getState().me?.id === me?.id,
      onRead: listing => {
        const confirmed = new Set((listing.content ?? []).filter(file =>
          !file.is_dir && completeSubtitleRevision(file.name, file.size)).map(file => file.name));
        if (active && confirmed.has(active.name)) preferSubtitle(active.name);
        if (privateSession || hasExplicitPassword(dir) || isAdultPath(dir)) return;
        // Clear stale manual choices only for confirmed writes. The player
        // defaults to the newest revision without persisting new paths.
        for (const { video, name } of saved) {
          if (!confirmed.has(name)) continue;
          const videoPath = join(dir, video);
          if (isAdultPath(videoPath)) continue;
          const previous = rememberedSubtitleTrack(videoPath);
          if (previous && previous !== name) rememberSubtitleTrack(videoPath, null);
        }
      },
    });
  };

  const saveBatchPack = async (result: Pick<SubtitleResult,"id"|"lang">, prior?:Report): Promise<void> => {
    const pairs=prior?prior.rows.filter(x=>x.status==="失败"):matchedPairs;
    if (!pairs.length || batchBusy) return;
    const replace=prior?.replace??replaceExisting;
    setBatchBusy(true);
    try {
      const res = await onlineSubtitles.saveBatch(
        dir,
        passwordFor(dir),
        result.id,
        result.lang ?? "",
        pairs.map(p => ({ video: p.video, file: p.file })),
        replace,
      );
      showReport(result.id,result.lang??"",pairs,res,replace,prior);
      await refreshSaved(res.saved);
      const nextSaved: Record<string, string> = {};
      for (const pair of pairs) {
        const hit = res.saved.find(s => s.video === pair.video);
        if (hit) nextSaved[`${join(dir, pair.video)}:${result.id}:${pair.file}`] = hit.name;
      }
      setSavedNames(prev => ({ ...prev, ...nextSaved }));
      setReplaceExisting(false);
      const summary = `已保存 ${res.saved.length} 集${res.skipped ? `，跳过 ${res.skipped} 集` : ""}`;
      if (res.errors?.length) toast.error(`${summary}，${res.errors.length} 集失败`);
      else toast.success(summary);
    } catch (error) {
      toast.error("批量下载字幕失败", error);
    } finally {
      setBatchBusy(false);
    }
  };

  const runAutoSeason = async (): Promise<void> => {
    if (seasonVideos.length <= 1 || autoBusy) return;
    setAutoBusy(true);
    try {
      const res = await onlineSubtitles.autoSeason(dir, passwordFor(dir), draft.trim(), replaceExisting);
      if(res.pairs)showReport(res.pack_id,res.lang??"",res.pairs,res,replaceExisting);
      await refreshSaved(res.saved);
      setReplaceExisting(false);
      const summary = `已保存 ${res.saved.length} 集${res.skipped ? `，跳过 ${res.skipped} 集` : ""}`;
      if (res.errors?.length) toast.error(`${summary}，${res.errors.length} 集失败`);
      else toast.success(summary);
    } catch (error) {
      toast.error("自动匹配整季字幕失败", error);
    } finally {
      setAutoBusy(false);
    }
  };

  const save = async (result: SubtitleResult, file: SubtitleFile): Promise<void> => {
    if (!activePath) return;
    setSaving(file.name);
    try {
      const { name } = await onlineSubtitles.save(activePath, passwordFor(dir), result.id, file.name, result.lang ?? "", replaceExisting);
      await refreshSaved([{ video: activeVideoName, name }]);
      setReplaceExisting(false);
      toast.success("字幕已保存");
      if (isDir && videos.length > 1) {
        setSavedNames(prev => ({ ...prev, [`${activePath}:${result.id}:${file.name}`]: name }));
      } else {
        onClose();
      }
    } catch (error) {
      toast.error("没有保存成功", error);
    } finally {
      setSaving("");
    }
  };

  const extractEmbedded = async (stream: EmbeddedSubtitleStream): Promise<void> => {
    if (!activePath || extractingIdx !== null) return;
    setExtractingIdx(stream.index);
    try {
      const { name } = await onlineSubtitles.extractEmbedded(activePath, passwordFor(dir), stream.index, replaceExisting);
      await refreshSaved([{ video: activeVideoName, name }]);
      setReplaceExisting(false);
      toast.success(`已提取内封字幕：${name}`);
      if (!isDir || videos.length <= 1) onClose();
    } catch (error) {
      toast.error("提取内封字幕失败", error);
    } finally {
      setExtractingIdx(null);
    }
  };

  const packSaved = chosen && matchedPairs.length > 0 && matchedPairs.every(pair =>
    savedNames[`${join(dir, pair.video)}:${chosen.id}:${pair.file}`]);
  const matches = sortedPackFiles.filter(item => item.matchesEpisode);
  const filtered = matches.length > 0 && matches.length < sortedPackFiles.length;
  const visibleFiles = filtered && !showAll ? matches : sortedPackFiles;
  const videoPrefix = activeVideoName.replace(/\.[^.]+$/, "").toLowerCase() + ".";
  const canReplace = existingSubs.some(file => season || file.name.toLowerCase().startsWith(videoPrefix));
  const selector = "h-11 min-w-0 w-full truncate rounded-[10px] bg-surface px-3 text-sm hairline";
  return (
    <Sheet open onClose={onClose} width={600} title={<span className="line-clamp-2 break-all">{title ? `找字幕 · ${title}` : "找字幕"}</span>}>
      <fieldset disabled={busy} className="min-w-0 space-y-3">
        {isDir && !rootHasVideos && rootFolders.length > 1 && (
          <Select label="剧季" className={selector} value={targetDir}
            options={rootFolders.map(f => [join(path, f.name), f.name] as const)}
            onChange={v => { changeTarget(); setPickedVideo(""); setSubDir(v); }} />
        )}
        {listing.isPending && <div className="skeleton h-11 rounded-[10px]" />}
        {listing.isError && <ErrorState compact error={listing.error} onRetry={() => listing.refetch()} />}
        {isDir && listing.isSuccess && !activePath && <p className="py-6 text-center text-muted">此目录没有视频</p>}
        {activePath && multiple && writable && statusQuery.data?.enabled && (
          <div className="flex gap-1 rounded-[14px] bg-surface p-1 hairline" role="group" aria-label="下载范围">
            {[false, true].map(all => (
              <button key={String(all)} type="button" aria-pressed={season === all}
                className={`h-10 flex-1 rounded-[10px] text-sm font-medium ${season === all ? "bg-raised text-accent-text hairline" : "text-muted hover:text-ink"}`}
                onClick={() => { if (all !== season) { changeTarget(); setWholeSeason(all); } }}>
                {all ? `整季 · ${seasonVideos.length} 集` : "单集"}
              </button>
            ))}
          </div>
        )}
        {activePath && (season || !isDir || !multiple
          ? <p className="line-clamp-2 break-all text-sm font-medium">{season ? basename(dir) : activeVideoName}</p>
          : <Select className={selector} label="选择视频" value={activeVideoName}
              options={videos.map(v => [v.name, v.name] as const)}
              onChange={v => { changeTarget(); setPickedVideo(v); }} />)}
        {activePath && statusQuery.isPending && <div aria-label="正在检查字幕服务" role="status" className="skeleton h-11 rounded-[10px]" />}
        {statusQuery.isError && <ErrorState compact error={statusQuery.error} onRetry={() => statusQuery.refetch()} />}
        {tokenMissing && <p className="py-5 text-sm">请在「管理 → 设置 → 影视库」配置射手网字幕令牌</p>}
        {assrtMissing && (
          <p className="rounded-[10px] bg-surface px-3 py-2 text-[12.5px] text-muted hairline">
            未配置射手网令牌，已启用迅雷与云端字幕源（可在「管理 → 设置 → 影视库」补充令牌）
          </p>
        )}
        {activePath && statusQuery.data?.enabled && <>
          {!chosen && <form className="flex gap-2" onSubmit={event => {
            event.preventDefault();
            if (draft.trim() === query) void results.refetch();
            else setQuery(draft.trim());
          }}>
            <label className="flex h-11 min-w-0 flex-1 items-center gap-2 rounded-[10px] bg-surface px-3 hairline focus-within:ring-2 focus-within:ring-accent">
              <MagnifyingGlassIcon size={17} className="shrink-0 text-muted" />
              <input value={draft} onChange={e => setDraft(e.target.value)} aria-label="字幕关键词"
                placeholder="片名、年份或集数" className="min-w-0 flex-1 bg-transparent text-base outline-none sm:text-sm" />
            </label>
            <button className="btn btn-line h-11" type="submit">搜索</button>
          </form>}
          {writable && canReplace && (
            <label className="flex min-h-10 cursor-pointer items-center gap-2 text-sm">
              <input type="checkbox" checked={replaceExisting} onChange={e => setReplaceExisting(e.target.checked)} className="size-4 accent-[var(--accent)]" />
              {season ? "整季优先用新版，保留原字幕" : "优先用新版，保留原字幕"}
            </label>
          )}
          {season && writable && !chosen && (
            <button type="button" className="btn btn-primary h-11 w-full" onClick={() => void runAutoSeason()}>
              <SparkleIcon size={17} weight="fill" />{autoBusy ? "正在匹配…" : "自动匹配并保存整季"}
            </button>
          )}
        </>}
      </fieldset>
      {report && season && writable && <section className="my-3 rounded-[14px] bg-surface p-3">
        <div className="max-h-44 overflow-auto" aria-live="polite">
          {report.rows.map(row=><div key={row.video} className="flex min-h-9 items-center gap-3 text-sm">
            <span className="min-w-0 flex-1 truncate">{row.video}</span><span className={row.status==="失败"?"text-danger":"text-muted"}>{row.status}</span>
          </div>)}
        </div>
        {report.rows.some(row=>row.status==="失败") && <button disabled={busy} className="btn btn-line mt-2 h-11 w-full" onClick={()=>void saveBatchPack(report,report)}>仅重试失败集</button>}
      </section>}
      {!chosen && !season && writable && (embeddedQuery.data?.streams?.length ?? 0) > 0 && (
        <section className="mt-4 rounded-[12px] bg-surface p-3 hairline">
          <p className="mb-2 text-[12.5px] font-medium text-ink">内封字幕提取到同目录</p>
          <ul className="divide-y divide-line">
            {embeddedQuery.data!.streams.map(stream => (
              <li key={stream.index} className="flex items-center justify-between gap-2 py-2 first:pt-0 last:pb-0">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13.5px] font-medium">{stream.label}</p>
                  <p className="font-mono text-[11.5px] text-faint">
                    {[stream.format?.toUpperCase() || stream.codec.toUpperCase(), stream.lang?.toUpperCase()].filter(Boolean).join(" · ")}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  className="btn btn-line h-9 shrink-0 px-3 text-[12.5px]"
                  onClick={() => void extractEmbedded(stream)}
                >
                  <ArrowDownIcon size={14} />
                  {extractingIdx === stream.index ? "提取中…" : "提取保存"}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {!chosen && statusQuery.data?.enabled && activePath && (
        <div className="mt-4">
          {results.isPending && <div className="space-y-2">{Array.from({ length: 4 }, (_, i) => <div key={i} className="skeleton h-14 rounded-[12px]" />)}</div>}
          {results.isError && <ErrorState compact error={results.error} onRetry={() => results.refetch()} />}
          {results.data && !results.data.items.some(result => result.id > 0) && <p className="py-10 text-center text-[13.5px] text-muted">没有找到，换个关键词试试</p>}
          <ul className="divide-y divide-line">
            {results.data?.items.filter(result => result.id > 0).sort((a,b)=>season?0:subtitleFit(activeVideoName,b)-subtitleFit(activeVideoName,a)).map(result => (
              <li key={result.id} className="flex items-center gap-3 py-3 max-sm:-mx-1 max-sm:px-1 sm:rounded-[10px] sm:px-2 hover:bg-[var(--hover)]">
                <button type="button" className="min-w-0 flex-1 text-left" disabled={busy} onClick={event => { lastResult.current = event.currentTarget; setShowAll(false); setReport(null); setChosen(result); }}>
                  <span className="line-clamp-2 [overflow-wrap:anywhere] text-[14px] font-medium leading-snug">{result.name}</span>
                  {result.video && result.video !== result.name && <span className="mt-0.5 block truncate text-[12px] text-faint">{result.video}</span>}
                  <span className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11.5px] text-muted">
                    {result.provider && <span className="rounded-[6px] bg-accent-soft px-1.5 py-0.5 font-medium text-accent-text">{result.provider}</span>}
                    {result.lang && <span className="rounded-[6px] px-1.5 py-0.5 hairline">{result.lang}</span>}
                    {result.type && <span className="rounded-[6px] px-1.5 py-0.5 font-mono hairline">{result.type}</span>}
                    {!season && <span className="text-accent-text tabular">匹配 {subtitleFit(activeVideoName,result)} 分</span>}
                    {result.score ? <span className="inline-flex items-center gap-0.5 tabular"><StarIcon size={10} weight="fill" className="text-accent-text" />{result.score}</span> : null}
                  </span>
                </button>
                <span className="flex shrink-0 items-center justify-end">
                  {!season && result.direct_file && writable ? (
                    <button
                      type="button"
                      disabled={busy || !listing.isSuccess}
                      className="btn btn-primary h-9 px-3 text-[12.5px]"
                      onClick={() => void save(result, { name: result.direct_file! })}
                    >
                      <ArrowDownIcon size={13} />
                      {saving === result.direct_file ? "保存中…" : "保存"}
                    </button>
                  ) : (
                    <button
                      type="button"
                      aria-label={`查看 ${result.name}`}
                      disabled={busy}
                      className="grid size-9 place-items-center rounded-[10px] text-muted hover:bg-[var(--hover)] hover:text-ink"
                      onClick={event => { lastResult.current = event.currentTarget; setShowAll(false); setReport(null); setChosen(result); }}
                    >
                      <CaretRightIcon size={16} aria-hidden />
                    </button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {chosen && (
        <div className="mt-4">
          <button ref={backButton} disabled={busy} className="mb-2 min-h-10 inline-flex items-center gap-1 text-[13px] text-muted hover:text-ink" onClick={() => setChosen(null)}><CaretLeftIcon size={13} />返回结果</button>
          <p className="truncate text-[14px] font-medium">{chosen.name}</p>
          {files.isPending && <div className="mt-3 skeleton h-12 rounded-[12px]" />}
          {files.isError && <ErrorState compact className="mt-3" error={files.error} onRetry={() => files.refetch()} />}
          {files.data && !files.data.items?.length && <p className="mt-4 text-[13px] text-muted">这个字幕包没有可用文件</p>}
          {!writable && listing.isSuccess && (
            <p className="mt-3 rounded-[10px] bg-surface px-3 py-2 text-[12.5px] text-muted hairline">此目录只读，无法保存字幕。</p>
          )}
          {season && !!files.data?.items?.length && writable && (
            matchedPairs.length ? (
              <button type="button" disabled={busy || !!packSaved || report?.id===chosen.id} onClick={() => void saveBatchPack(chosen)}
                className="btn btn-primary mt-3 h-11 w-full">
                <ArrowDownIcon size={16} />
                {report?.id===chosen.id?"已处理":packSaved ? "已保存" : batchBusy ? "正在保存…" : `保存匹配的 ${matchedPairs.length} / ${seasonVideos.length} 集`}
              </button>
            ) : <p className="py-4 text-sm text-muted">没有匹配的集数，请换一个字幕包</p>
          )}
          {season && <ul className="mt-3 divide-y divide-line">
            {matchedPairs.map(pair => <li key={pair.video} className="flex gap-3 py-3 text-sm">
              <span className="shrink-0 tabular">第 {pair.ep} 集</span>
              <span className="min-w-0 [overflow-wrap:anywhere] text-muted">{pair.file}</span>
              {savedNames[`${join(dir, pair.video)}:${chosen.id}:${pair.file}`] && <CheckIcon aria-label="已保存" className="shrink-0 text-accent-text" />}
            </li>)}
          </ul>}
          {!season && <ul className="mt-2 divide-y divide-line">
            {visibleFiles.map(({ file, matchesEpisode }) => {
              const savedKey = `${activePath}:${chosen.id}:${file.name}`;
              const savedName = savedNames[savedKey];
              return (
                <li key={file.name} className="flex items-center gap-2.5 py-2.5">
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere] text-[14px]" title={file.name}>{file.name}</span>
                  {matchesEpisode && showAll && (
                    <span className="shrink-0 rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent-text">本集</span>
                  )}

                  {savedName ? (
                    <span className="inline-flex h-8 shrink-0 items-center gap-1 rounded-[10px] bg-accent-soft px-3 text-[12.5px] font-medium text-accent-text" title={savedName}>
                      <CheckIcon size={14} weight="bold" />已下载
                    </span>
                  ) : (
                    <button className="btn btn-primary h-11 shrink-0 px-3 text-[13px]" disabled={busy || !writable || !listing.isSuccess} onClick={() => void save(chosen, file)}>
                      <ArrowDownIcon size={14} />{saving === file.name ? "下载中…" : "保存"}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>}
          {!season && filtered && <button className="btn btn-line mt-2 h-11 w-full" aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>
            {showAll ? "只看本集" : `查看全部 ${sortedPackFiles.length} 个文件`}
          </button>}
        </div>
      )}
    </Sheet>
  );
}
