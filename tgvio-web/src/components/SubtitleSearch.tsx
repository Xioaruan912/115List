import { ArrowDownIcon, CaretLeftIcon, CheckIcon, FolderSimpleIcon, MagnifyingGlassIcon, SparkleIcon, StarIcon, SubtitlesIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { isMatchingEpisodeFile, matchEpisodeSubtitles, onlineSubtitles, type SubtitleFile, type SubtitleResult } from "../api/subtitles";
import { passwordFor, useDir } from "../hooks/useDir";
import * as actions from "../lib/actions";
import { kindOf } from "../lib/kind";
import { basename, join, parent } from "../lib/path";
import { can, Perm } from "../lib/perm";
import { preferSubtitle } from "../lib/subtitles";
import { useSession } from "../stores/session";
import { toast } from "../stores/toast";
import { ErrorState } from "./ErrorState";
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
  const [saving, setSaving] = useState("");
  const [batchBusy, setBatchBusy] = useState(false);
  const [autoBusy, setAutoBusy] = useState(false);
  const [replaceExisting, setReplaceExisting] = useState(true);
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
  const results = useQuery({
    queryKey: ["subtitle-search", activePath, query],
    queryFn: () => onlineSubtitles.search(activePath, passwordFor(dir), query),
    enabled: !tokenMissing && !!activePath,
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

  const saveBatchPack = async (result: SubtitleResult): Promise<void> => {
    if (!matchedPairs.length || batchBusy) return;
    setBatchBusy(true);
    try {
      const res = await onlineSubtitles.saveBatch(
        dir,
        passwordFor(dir),
        result.id,
        result.lang ?? "",
        matchedPairs.map(p => ({ video: p.video, file: p.file })),
        replaceExisting,
      );
      const activeSaved = res.saved.find(s => s.video === activeVideoName);
      if (activeSaved) preferSubtitle(activeSaved.name);
      await actions.reload(dir, true);
      const nextSaved: Record<string, string> = {};
      for (const pair of matchedPairs) {
        const hit = res.saved.find(s => s.video === pair.video);
        if (hit) nextSaved[`${result.id}:${pair.file}`] = hit.name;
      }
      setSavedNames(prev => ({ ...prev, ...nextSaved }));
      toast.success(`已批量下载 ${res.saved.length} 集字幕到同目录`, res.skipped ? `跳过 ${res.skipped} 集已有字幕` : undefined);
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
      const res = await onlineSubtitles.autoSeason(dir, passwordFor(dir), query || draft.trim(), replaceExisting);
      const activeSaved = res.saved.find(s => s.video === activeVideoName);
      if (activeSaved) preferSubtitle(activeSaved.name);
      await actions.reload(dir, true);
      toast.success(`整季字幕已自动匹配（${res.saved.length}/${res.total_videos} 集）`, res.pack_name);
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
      preferSubtitle(name);
      await actions.reload(dir, true);
      toast.success("字幕已下载到同目录", name);
      if (isDir && videos.length > 1) {
        setSavedNames(prev => ({ ...prev, [`${result.id}:${file.name}`]: name }));
      } else {
        onClose();
      }
    } catch (error) {
      toast.error("没有保存成功", error);
    } finally {
      setSaving("");
    }
  };

  const sheetTitle = title ? `找字幕 · ${title}` : "在线搜索字幕";

  return (
    <Sheet open onClose={onClose} width={640} title={sheetTitle}
      footer={<p className="mr-auto text-[12px] text-faint">字幕来自 <a href="https://assrt.net" target="_blank" rel="noreferrer" className="underline hover:text-ink">射手网 assrt.net</a> · 直接保存至视频同目录</p>}>

      {/* Season / subfolder switcher for TV series folders */}
      {isDir && !rootHasVideos && rootFolders.length > 1 && (
        <div className="mb-3 flex flex-wrap items-center gap-1.5">
          {rootFolders.map(folder => {
            const fp = join(path, folder.name);
            const active = targetDir === fp;
            return (
              <button key={folder.name} type="button" onClick={() => { setSubDir(fp); setPickedVideo(""); setChosen(null); }}
                className={`h-8 rounded-full px-3 text-[12.5px] font-medium transition-colors ${active ? "bg-accent text-accent-ink" : "bg-surface text-muted hairline hover:text-ink"}`}>
                {folder.name}
              </button>
            );
          })}
        </div>
      )}

      {/* Target directory & video indicator */}
      <div className="mb-3 rounded-[12px] bg-surface px-3.5 py-2.5 hairline">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px]">
          <span className="inline-flex min-w-0 items-center gap-1.5 text-muted">
            <FolderSimpleIcon size={14} className="shrink-0" />
            <span className="truncate" title={dir}>同目录：{basename(dir) || dir}</span>
          </span>
          {isDir && existingSubs.length > 0 && (
            <span className="shrink-0 rounded-full bg-accent-soft px-2 py-0.5 text-[11.5px] font-medium text-accent-text tabular">
              已有 {existingSubs.length} 个字幕
            </span>
          )}
        </div>
        {isDir && listing?.isPending && (
          <div className="mt-2 skeleton h-7 rounded-lg" />
        )}
        {isDir && listing?.isError && (
          <ErrorState compact className="mt-2" error={listing.error} onRetry={() => listing.refetch()} />
        )}
        {isDir && !listing?.isPending && !listing?.isError && videos.length === 0 && (
          <p className="mt-1.5 text-[13px] text-muted">该目录里没有找到视频文件，请先进入具体影片或剧季文件夹再试。</p>
        )}
        {isDir && videos.length === 1 && (
          <p className="mt-1 truncate text-[13px] font-medium text-ink" title={videos[0].name}>{videos[0].name}</p>
        )}
        {isDir && videos.length > 1 && (
          <div className="mt-2 flex gap-1.5 overflow-x-auto pb-1">
            {videos.map(v => {
              const active = v.name === activeVideoName;
              return (
                <button key={v.name} type="button" onClick={() => setPickedVideo(v.name)} title={v.name}
                  className={`max-w-[240px] shrink-0 truncate rounded-[8px] px-2.5 py-1 text-[12.5px] transition-colors ${active ? "bg-accent font-medium text-accent-ink" : "bg-[var(--hover)] text-muted hover:text-ink"}`}>
                  {v.name}
                </button>
              );
            })}
          </div>
        )}
        {!isDir && (
          <p className="mt-1 truncate text-[13px] font-medium text-ink" title={basename(path)}>{basename(path)}</p>
        )}
      </div>

      {/* One-click whole-season auto-match card */}
      {seasonVideos.length > 1 && !tokenMissing && writable && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2.5 rounded-[12px] bg-surface px-3.5 py-2.5 hairline">
          <div className="min-w-0">
            <p className="text-[13px] font-medium text-ink">整季一键配齐（共 {seasonVideos.length} 集）</p>
            <label className="mt-0.5 inline-flex cursor-pointer items-center gap-1.5 text-[12px] text-muted">
              <input type="checkbox" checked={replaceExisting} onChange={e => setReplaceExisting(e.target.checked)} className="accent-[var(--accent)]" />
              <span>替换已有同名字幕</span>
            </label>
          </div>
          <button
            type="button"
            disabled={autoBusy || batchBusy}
            onClick={() => void runAutoSeason()}
            className="btn btn-primary h-9 shrink-0 px-3.5 text-[13px]"
          >
            <SparkleIcon size={14} weight="fill" />
            {autoBusy ? "正在匹配整季…" : "一键自动匹配整季字幕"}
          </button>
        </div>
      )}

      <form className="flex items-center gap-2" onSubmit={event => { event.preventDefault(); setChosen(null); setQuery(draft.trim()); }}>
        <label className="flex h-10 flex-1 items-center gap-2 rounded-[11px] bg-surface px-3 hairline focus-within:text-ink">
          <MagnifyingGlassIcon size={16} className="shrink-0 text-muted" />
          <input value={draft} onChange={event => setDraft(event.target.value)}
            placeholder={activeVideoName ? `按文件名匹配：${activeVideoName}` : "输入片名或集数搜索字幕"} aria-label="字幕关键词"
            className="min-w-0 flex-1 bg-transparent text-[14px] outline-none placeholder:text-faint" />
        </label>
        <button className="btn btn-line h-10" type="submit" disabled={!activePath}>搜索</button>
      </form>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[12.5px] text-muted">
        <p>
          {query ? `按「${query}」搜索` : "默认按当前视频文件名自动匹配，下载后按视频名保存在同目录。"}
        </p>
        {seasonVideos.length <= 1 && writable && !tokenMissing && (
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-[12px] text-muted">
            <input type="checkbox" checked={replaceExisting} onChange={e => setReplaceExisting(e.target.checked)} className="accent-[var(--accent)]" />
            <span>替换已有同名字幕</span>
          </label>
        )}
      </div>

      {!chosen && tokenMissing && (
        <div className="mt-4 rounded-[14px] bg-surface p-4 hairline">
          <p className="text-[14px] font-medium">尚未配置射手网 (assrt.net) 字幕令牌</p>
          <p className="mt-1 text-[12.5px] leading-relaxed text-muted">
            在线字幕搜索需要免费的 assrt API 令牌。前往「管理 → 设置 → 影视库」填入令牌后即可直接按片名/文件名匹配下载。
          </p>
        </div>
      )}

      {!chosen && !tokenMissing && activePath && (
        <div className="mt-4">
          {results.isPending && <div className="space-y-2">{Array.from({ length: 4 }, (_, i) => <div key={i} className="skeleton h-14 rounded-[12px]" />)}</div>}
          {results.isError && <ErrorState compact error={results.error} onRetry={() => results.refetch()} />}
          {results.data && !results.data.items.some(result => result.id > 0) && <p className="py-10 text-center text-[13.5px] text-muted">没有找到，换个关键词试试</p>}
          <ul className="divide-y divide-line">
            {results.data?.items.filter(result => result.id > 0).map(result => (
              <li key={result.id}>
                <button className="flex w-full items-start gap-3 py-3 text-left hover:bg-[var(--hover)] max-sm:-mx-1 max-sm:px-1 sm:rounded-[10px] sm:px-2" onClick={() => setChosen(result)}>
                  <SubtitlesIcon size={18} className="mt-0.5 shrink-0 text-muted" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px] font-medium">{result.name}</span>
                    {result.video && result.video !== result.name && <span className="block truncate text-[12px] text-faint">{result.video}</span>}
                  </span>
                  <span className="flex shrink-0 flex-col items-end gap-1 text-[11.5px] text-muted">
                    <span className="flex gap-1">
                      {result.lang && <span className="rounded-[6px] px-1.5 py-0.5 hairline">{result.lang}</span>}
                      {result.type && <span className="rounded-[6px] px-1.5 py-0.5 font-mono hairline">{result.type}</span>}
                    </span>
                    {result.score ? <span className="inline-flex items-center gap-0.5 tabular"><StarIcon size={10} weight="fill" className="text-accent-text" />{result.score}</span> : null}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {chosen && (
        <div className="mt-4">
          <button className="mb-2 inline-flex items-center gap-1 text-[13px] text-muted hover:text-ink" onClick={() => setChosen(null)}><CaretLeftIcon size={13} />返回结果</button>
          <p className="truncate text-[14px] font-medium">{chosen.name}</p>
          {files.isPending && <div className="mt-3 skeleton h-12 rounded-[12px]" />}
          {files.isError && <ErrorState compact className="mt-3" error={files.error} onRetry={() => files.refetch()} />}
          {files.data && !files.data.items?.length && <p className="mt-4 text-[13px] text-muted">这个字幕包里没有能直接用的字幕文件（可能是压缩包），换一个试试。</p>}
          {!writable && (
            <p className="mt-3 rounded-[10px] bg-surface px-3 py-2 text-[12.5px] text-muted hairline">当前账号或档案对该目录为只读，无法写入字幕文件。</p>
          )}
          {seasonVideos.length > 1 && matchedPairs.length >= 2 && writable && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-[12px] bg-accent-soft px-3.5 py-2.5">
              <p className="text-[13px] font-medium text-accent-text tabular">已自动对应本季 {matchedPairs.length} / {seasonVideos.length} 集</p>
              <button
                type="button"
                disabled={batchBusy || !!saving}
                onClick={() => void saveBatchPack(chosen)}
                className="btn btn-primary h-8 shrink-0 px-3 text-[12.5px]"
              >
                <ArrowDownIcon size={13} />
                {batchBusy ? "正在批量下载…" : `一键下载全部 ${matchedPairs.length} 集到同目录`}
              </button>
            </div>
          )}
          <ul className="mt-2 divide-y divide-line">
            {sortedPackFiles.map(({ file, matchesEpisode }) => {
              const savedKey = `${chosen.id}:${file.name}`;
              const savedName = savedNames[savedKey];
              return (
                <li key={file.name} className="flex items-center gap-2.5 py-2.5">
                  <span className="min-w-0 flex-1 truncate text-[13.5px]" title={file.name}>{file.name}</span>
                  {matchesEpisode && (
                    <span className="shrink-0 rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent-text">匹配当前集</span>
                  )}
                  {file.size && <span className="shrink-0 text-[12px] text-faint">{file.size}</span>}
                  {savedName ? (
                    <span className="inline-flex h-8 shrink-0 items-center gap-1 rounded-[10px] bg-accent-soft px-3 text-[12.5px] font-medium text-accent-text" title={savedName}>
                      <CheckIcon size={14} weight="bold" />已下载
                    </span>
                  ) : (
                    <button className="btn btn-primary h-8 shrink-0 px-3 text-[13px]" disabled={!!saving || !writable} onClick={() => void save(chosen, file)}>
                      <ArrowDownIcon size={14} />{saving === file.name ? "下载中…" : "下载到同目录"}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </Sheet>
  );
}
