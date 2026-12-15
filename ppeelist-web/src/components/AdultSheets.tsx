import { PrivatePhone } from "../player/devices/phone/private/Session";
import { MovieActions } from "./PrivateCinema";
import { bookmarkSeconds, isInProgress } from "../lib/privatePlayback";
import {
  ArrowCounterClockwiseIcon, ArrowsClockwiseIcon, BellIcon, BookmarkSimpleIcon, BroadcastIcon, CaretLeftIcon, CaretRightIcon, ChatCenteredTextIcon, CheckIcon, CloudArrowDownIcon, CopyIcon, EyeIcon, FilmSlateIcon, FilmStripIcon, FolderOpenIcon, FolderSimpleIcon, HeartIcon, ImageIcon, LinkIcon, ListBulletsIcon, MagnetIcon, MagnifyingGlassIcon, PlayIcon, PlusIcon, SparkleIcon, StarIcon, SubtitlesIcon, TrashIcon, UserIcon, UserPlusIcon, XIcon,
} from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useContext,useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useLocation } from "wouter";
import {
  adult, adultActorAvatarSrc, adultImageSrc, adultProxyImageSrc, type AdultActorCard, type AdultBookmark, type AdultDiscoverItem, type AdultFollow, type AdultItem, type AdultMPVLinks, type AdultMeta, type AdultOrganizeStep, type AdultRenameStep, type AdultReverseCandidate, type AdultSubtitleHit, type AdultSubtitlePreview, type AdultWishItem, type AdultWishRule,
} from "../api/adult";
import * as fs from "../api/fs";
import type { ResourceHit } from "../api/resources";
import { ErrorState } from "./ErrorState";
import { Sheet } from "./Sheet";
import { formatBytes } from "../lib/format";
import { buildExternalPlayers, detectClientOS } from "../lib/externalPlayers";
import { encodePath } from "../lib/path";
import { loadPreferredExternal, savePreferredExternal } from "../lib/playerPrefs";
import { formatClock } from "../lib/progress";
import { isAdmin as checkIsAdmin } from "../lib/perm";
import { useSession } from "../stores/session";
import { toast } from "../stores/toast";

const DISC_SEEN_KEY = "ppeelist:adult-discover-seen";

function readSeenDisc(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(DISC_SEEN_KEY) ?? "[]");
    return Array.isArray(raw) ? raw.filter((s): s is string => typeof s === "string") : [];
  } catch { return []; }
}

function saveSeenDisc(codes: string[]): void {
  try { localStorage.setItem(DISC_SEEN_KEY, JSON.stringify(codes.slice(-120))); } catch { /* ignore */ }
}

function upgradeSampleUrl(url: string): string {
  if (!url) return url;
  if (url.includes("dmm.co.jp/") && url.includes("/digital/video/") && !url.includes("jp-")) {
    return url.replace(/-(\d+\.jpg)$/i, "jp-$1");
  }
  return url;
}

function externalCoverSrc(url?: string): string {
  if (!url) return "";
  if (url.startsWith("/api/")) {
    return adultImageSrc(url);
  }
  if (url.startsWith("https://")) {
    return adultProxyImageSrc(url);
  }
  return url;
}

function AdultLightbox({ gallery, setGallery, proxyExternal = true }: {
  gallery: { images: string[]; index: number } | null;
  setGallery: React.Dispatch<React.SetStateAction<{ images: string[]; index: number } | null>>;
  proxyExternal?: boolean;
}) {
  const touchStartX = useRef<number | null>(null);
  useEffect(() => {
    if (!gallery) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        setGallery(g => g ? { ...g, index: (g.index - 1 + g.images.length) % g.images.length } : null);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        setGallery(g => g ? { ...g, index: (g.index + 1) % g.images.length } : null);
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setGallery(null);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [gallery, setGallery]);

  if (!gallery || gallery.images.length === 0) return null;
  const rawUrl = gallery.images[gallery.index] ?? gallery.images[0];
  const upgraded = upgradeSampleUrl(rawUrl);
  const src = upgraded.startsWith("/api/")
    ? adultImageSrc(upgraded)
    : (proxyExternal ? externalCoverSrc(upgraded) : upgraded);

  return createPortal(
    <div className="fixed inset-0 z-[80] flex flex-col items-center justify-center bg-black/95 p-3 select-none"
      onClick={() => setGallery(null)}
      onTouchStart={e => { touchStartX.current = e.touches[0]?.clientX ?? null; }}
      onTouchEnd={e => {
        if (touchStartX.current === null) return;
        const dx = (e.changedTouches[0]?.clientX ?? touchStartX.current) - touchStartX.current;
        touchStartX.current = null;
        if (Math.abs(dx) > 40) {
          setGallery(g => g ? { ...g, index: dx < 0 ? (g.index + 1) % g.images.length : (g.index - 1 + g.images.length) % g.images.length } : null);
        }
      }}>
      <div className="absolute right-4 top-4 flex items-center gap-2" onClick={e => e.stopPropagation()}>
        <span className="rounded-full bg-white/15 px-2.5 py-1 font-mono text-[12px] text-white tabular backdrop-blur-md">
          {gallery.index + 1} / {gallery.images.length}
        </span>
        <button type="button" onClick={() => setGallery(null)} aria-label="关闭预览"
          className="grid size-9 place-items-center rounded-full bg-white/15 text-white backdrop-blur-md hover:bg-white/25">
          <XIcon size={18} />
        </button>
      </div>
      {gallery.images.length > 1 && (
        <>
          <button type="button" aria-label="上一张"
            onClick={e => { e.stopPropagation(); setGallery(g => g ? { ...g, index: (g.index - 1 + g.images.length) % g.images.length } : null); }}
            className="absolute left-2.5 top-1/2 z-10 -translate-y-1/2 grid size-10 place-items-center rounded-full bg-black/55 text-white backdrop-blur-md hover:bg-white/25">
            <CaretLeftIcon size={20} />
          </button>
          <button type="button" aria-label="下一张"
            onClick={e => { e.stopPropagation(); setGallery(g => g ? { ...g, index: (g.index + 1) % g.images.length } : null); }}
            className="absolute right-2.5 top-1/2 z-10 -translate-y-1/2 grid size-10 place-items-center rounded-full bg-black/55 text-white backdrop-blur-md hover:bg-white/25">
            <CaretRightIcon size={20} />
          </button>
        </>
      )}
      <img src={src} alt="" referrerPolicy="no-referrer"
        onClick={e => e.stopPropagation()}
        onError={e => {
          if (e.currentTarget.src !== rawUrl && !rawUrl.startsWith("/api/")) e.currentTarget.src = rawUrl;
        }}
        className="w-[94vw] max-w-[960px] max-h-[82dvh] rounded-[12px] object-contain" />
      <p className="mt-3 text-[12px] text-white/60">左右滑动或点击箭头切换</p>
    </div>,
    document.body,
  );
}

function AdultResourceThumb({ src }: { src: string }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) return null;
  return (
    <div className="relative aspect-[16/10] w-[92px] shrink-0 overflow-hidden rounded-[8px] bg-surface hairline sm:w-[116px]">
      <img src={adultImageSrc(src)} alt="" loading="lazy" onError={() => setFailed(true)} className="size-full object-cover" />
    </div>
  );
}

type ResFilter = "all" | "中字" | "4K" | "破解无码";
type ResSort = "default" | "seeders" | "size";

export function AdultResourceSheet({ defaultDir, initialQuery = "", initialPlaylistId = "", ownedItems = [], onClose, onFindActor }: {
  defaultDir: string; initialQuery?: string; initialPlaylistId?: string; ownedItems?: AdultItem[]; onClose: () => void; onFindActor?: (actor: string) => void;
}) {
  const client = useQueryClient();
  const [query, setQuery] = useState(initialQuery);
  const [searched, setSearched] = useState(initialQuery.trim());
  const [resFilter, setResFilter] = useState<ResFilter>("all");
  const [resSort, setResSort] = useState<ResSort>("default");
  const [saving, setSaving] = useState<Set<string>>(new Set());
  const [done, setDone] = useState<Set<string>>(new Set());
  const [wished, setWished] = useState<Set<string>>(new Set());
  const [discCat, setDiscCat] = useState<"hot" | "cnsub" | "top" | "new" | "weekly" | "top250" | "fc2" | "all" | "list">(
    initialPlaylistId ? "list" : "hot",
  );
  const [discRound, setDiscRound] = useState(() => Date.now());
  const seenDiscRef = useRef<string[]>(readSeenDisc());
  const [gallery, setGallery] = useState<{ images: string[]; index: number } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [reverseBusy, setReverseBusy] = useState(false);
  const uploadInFlight = useRef(false);
  const [pendingImage, setPendingImage] = useState<File | null>(null);
  const [reversePreview, setReversePreview] = useState<string | null>(null);
  const [reverseResults, setReverseResults] = useState<AdultReverseCandidate[] | null>(null);
  const [playlistInput, setPlaylistInput] = useState(initialPlaylistId);
  const [playlistTarget, setPlaylistTarget] = useState(initialPlaylistId.trim());
  const [playlistPage, setPlaylistPage] = useState(1);
  const [playlistItems, setPlaylistItems] = useState<AdultDiscoverItem[]>([]);
  const [batchWishing, setBatchWishing] = useState(false);

  const ownedMatch = useMemo(() => {
    const qNorm = searched.trim().toUpperCase();
    if (!qNorm || ownedItems.length === 0) return null;
    return ownedItems.find(it => (it.code || "").toUpperCase() === qNorm) ?? null;
  }, [searched, ownedItems]);

  useEffect(() => {
    return () => {
      if (reversePreview) URL.revokeObjectURL(reversePreview);
    };
  }, [reversePreview]);

  // File selection and paste are local preview only. No bytes leave the device
  // until the user confirms this particular image and its external recipient.
  const stageImage = (file: File): void => {
    if (uploadInFlight.current) return;
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 8 * 1024 * 1024) {
      toast.info("请选择不超过 8 MiB 的 JPEG、PNG 或 WebP 图片");
      return;
    }
    setPendingImage(file);
    setReversePreview(URL.createObjectURL(file));
    setReverseResults(null);
  };
  const discardImage = (): void => { setPendingImage(null); setReversePreview(null); };
  const sendImage = async (): Promise<void> => {
    if (!pendingImage || uploadInFlight.current) return;
    uploadInFlight.current = true;
    const blob = pendingImage;
    const filename = "capture." + (blob.type === "image/jpeg" ? "jpg" : blob.type.split("/")[1]);
    setPendingImage(null);
    setReverseBusy(true);
    setSearched("");
    try {
      const res = await adult.reverseSearch(blob, filename);
      setReverseResults(res.candidates ?? []);
      if (!(res.candidates?.length)) toast.info("未识别到匹配的番号", "可换一张更清晰的画面截图");
    } catch (e) {
      toast.error("以图搜番失败", e);
      setReverseResults([]);
    } finally {
      uploadInFlight.current = false;
      setReverseBusy(false);
    }
  };

  const playlistQuery = useQuery({
    queryKey: ["adult-playlist", playlistTarget, playlistPage],
    queryFn: () => adult.playlist(playlistTarget, playlistPage),
    enabled: discCat === "list" && !!playlistTarget && !searched && !reverseBusy && !pendingImage && reverseResults === null,
    staleTime: 10 * 60_000,
    retry: false,
  });

  useEffect(() => {
    if (!playlistQuery.data) return;
    setPlaylistItems(prev => {
      const base = playlistPage === 1 ? [] : prev;
      const seen = new Set(base.map(i => i.code));
      const next = [...base];
      for (const it of playlistQuery.data.items ?? []) {
        if (!seen.has(it.code)) {
          seen.add(it.code);
          next.push(it);
        }
      }
      return next;
    });
  }, [playlistQuery.data, playlistPage]);

  const discoverQuery = useQuery({
    queryKey: ["adult-discover", discCat, discRound],
    queryFn: async () => {
      const cat = discCat === "list" ? "hot" : discCat;
      const res = await adult.discover(seenDiscRef.current.slice(-120), cat);
      const newCodes = (res.items ?? []).map(i => i.code).filter(Boolean);
      const merged = Array.from(new Set([...seenDiscRef.current, ...newCodes])).slice(-120);
      seenDiscRef.current = merged;
      saveSeenDisc(merged);
      return res;
    },
    enabled: !searched && !reverseBusy && !pendingImage && discCat !== "list" && reverseResults === null,
    staleTime: Infinity,
    gcTime: 5 * 60_000,
    retry: false,
  });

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

  const rawItems = searchQuery.data?.items ?? [];
  const items = useMemo(() => {
    const filtered = rawItems.filter(it => {
      const tags = it.tags ?? [];
      if (resFilter === "中字") return tags.includes("中字");
      if (resFilter === "4K") return tags.includes("4K");
      if (resFilter === "破解无码") return tags.includes("破解") || tags.includes("无码");
      return true;
    });
    if (resSort === "seeders") return [...filtered].sort((a, b) => (b.seeders ?? 0) - (a.seeders ?? 0));
    if (resSort === "size") return [...filtered].sort((a, b) => (b.size ?? 0) - (a.size ?? 0));
    return filtered;
  }, [rawItems, resFilter, resSort]);
  const sources = searchQuery.data?.sources ?? [];

  const submitSearch = (e: React.FormEvent): void => {
    e.preventDefault();
    const raw = query.trim();
    if (!raw) return;
    discardImage();
    if (/javdb[^/]*\/lists\/[A-Za-z0-9]+/i.test(raw)) {
      setReverseResults(null);
      setSearched("");
      setDiscCat("list");
      setPlaylistInput(raw);
      setPlaylistTarget(raw);
      setPlaylistPage(1);
      setPlaylistItems([]);
      return;
    }
    setReverseResults(null);
    setSearched(raw);
  };

  return (
    <Sheet open onClose={onClose} width={700} title="私密找资源">
      <div onPaste={e => {
        const items = e.clipboardData?.items;
        if (!items) return;
        for (const it of Array.from(items)) {
          if (it.type.startsWith("image/")) {
            const file = it.getAsFile();
            if (file) {
              e.preventDefault();
              stageImage(file);
            }
            break;
          }
        }
      }}>
      <form className="flex items-center gap-2" onSubmit={submitSearch}>
        <div className="relative flex-1">
          <MagnifyingGlassIcon size={17} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-faint" />
          <input type="text" inputMode="search" enterKeyHint="search" className="field h-11 pl-10 pr-4 text-[15px]"
            value={query} onChange={e => setQuery(e.target.value)}
            placeholder="输入番号、演员名或粘贴截图/JavDB片单链接…" autoFocus aria-label="番号或演员名" />
        </div>
        <input ref={fileInputRef} type="file" accept="image/jpeg,image/png,image/webp" className="hidden"
          onChange={e => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) stageImage(f);
          }} />
        <button type="button" className="btn btn-line h-11 shrink-0 px-3 text-[13px]" disabled={reverseBusy}
          onClick={() => fileInputRef.current?.click()} aria-label="以图搜番" title="上传或直接 Ctrl+V 粘贴截图以图搜番">
          <ImageIcon size={17} /><span className={reverseBusy ? "inline" : "hidden sm:inline"}>{reverseBusy ? "识图中…" : "以图搜番"}</span>
        </button>
        <button type="submit" className="btn btn-primary h-11 shrink-0 px-4 text-[14px]" disabled={!query.trim() || searchQuery.isFetching}>
          {searchQuery.isFetching ? "搜索中…" : "搜索"}
        </button>
      </form>

      {pendingImage && (
        <section aria-label="确认发送图片" className="mt-3 rounded-[12px] bg-surface p-3 hairline">
          <div className="flex items-start gap-3">
            {reversePreview && <img src={reversePreview} alt="待发送截图的本地预览" className="h-14 w-20 rounded-md object-contain" />}
            <div className="text-[13px]"><p className="font-medium">此图还未发送</p>
              <p className="mt-1 text-muted">同意后，完整图片会交给本站服务器，并可能转发给第三方 AVScan（avscan.cc）识别。请先检查图片中是否有个人信息。</p></div>
          </div>
          <div className="mt-2 flex justify-end gap-2">
            <button type="button" className="btn btn-line" onClick={discardImage}>取消发送</button>
            <button type="button" className="btn btn-primary" onClick={() => void sendImage()}>同意并发送此图</button>
          </div>
        </section>
      )}
      {/* Reverse Image Search Results Panel */}
      {(reverseBusy || reverseResults !== null) && !searched && (
        <div className="mt-4 rounded-[12px] p-3 hairline">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              {reversePreview && (
                <img src={reversePreview} alt="" className="h-10 w-16 rounded-[6px] object-cover hairline" />
              )}
              <span className="text-[12.5px] font-medium text-muted">
                {reverseBusy ? "正在识别截图中的番号…" : `以图搜番候选（${reverseResults?.length ?? 0}）`}
              </span>
            </div>
            <button type="button" className="btn btn-ghost h-7 px-2 text-[12px] text-faint hover:text-ink"
              onClick={() => { setReverseResults(null); setReversePreview(null); }}>
              清除识图
            </button>
          </div>
          {reverseBusy && <div className="mt-2.5 skeleton h-24 rounded-[10px]" />}
          {!reverseBusy && reverseResults && reverseResults.length > 0 && (
            <div className="mt-2.5 max-h-[48dvh] space-y-2.5 overflow-y-auto pr-0.5">
              {reverseResults.map(cand => {
                const topFrame = cand.frames?.[0];
                const isWished = wished.has(cand.video_code);
                return (
                  <div key={cand.video_code} className="rounded-[10px] p-2.5 hairline">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="rounded-[6px] bg-accent px-1.5 py-px font-mono text-[12px] font-semibold text-accent-ink">{cand.video_code}</span>
                        <span className="font-mono text-[11.5px] text-muted tabular">相似度 {Math.round(cand.similarity * 100)}%</span>
                        {topFrame?.timestamp && <span className="font-mono text-[11px] text-faint tabular">@{topFrame.timestamp}</span>}
                        {cand.in_library && <span className="rounded-[6px] bg-accent-soft px-1.5 py-px text-[10.5px] font-medium text-accent-text">库内已有</span>}
                      </div>
                      <div className="flex items-center gap-1.5">
                        {!cand.in_library && (
                          <button type="button" disabled={isWished}
                            onClick={() => {
                              setWished(s => new Set(s).add(cand.video_code));
                              void adult.wishlistAction({ action: "add", code: cand.video_code, rule: "cnsub", auto_offline: true })
                                .then(() => { void client.invalidateQueries({ queryKey: ["adult-wishlist"] }); toast.success("已加入心愿单", cand.video_code); })
                                .catch(e => { setWished(s => { const n = new Set(s); n.delete(cand.video_code); return n; }); toast.error("添加失败", e); });
                            }}
                            className={`btn h-7 px-2 text-[11.5px] ${isWished ? "btn-line text-accent-text" : "btn-line"}`}>
                            {isWished ? "已蹲守" : "+ 等中字"}
                          </button>
                        )}
                        <button type="button" className="btn btn-primary h-7 px-2.5 text-[11.5px]"
                          onClick={() => { setReverseResults(null); setQuery(cand.video_code); setSearched(cand.video_code); }}>
                          搜资源
                        </button>
                      </div>
                    </div>
                    {cand.frames && cand.frames.length > 0 && (
                      <div className="mt-2 flex gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none]">
                        {cand.frames.slice(0, 5).map((fr, idx) => (
                          fr.thumbnail_url ? (
                            <div key={idx} className="relative h-14 w-24 shrink-0 overflow-hidden rounded-[6px] bg-surface hairline">
                              <img src={externalCoverSrc(fr.thumbnail_url)} alt="" loading="lazy" referrerPolicy="no-referrer"
                                onError={e => { if (fr.thumbnail_url && e.currentTarget.src !== fr.thumbnail_url) e.currentTarget.src = fr.thumbnail_url; }}
                                className="size-full object-cover" />
                              {fr.timestamp && (
                                <span className="absolute bottom-0.5 right-0.5 rounded bg-black/70 px-1 py-px font-mono text-[9.5px] text-white tabular">{fr.timestamp}</span>
                              )}
                            </div>
                          ) : null
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {defaultDir && (
        <p className="mt-2 text-[12px] text-faint">离线下载将自动保存到私密目录：<span className="font-mono">{defaultDir}</span></p>
      )}
      {ownedMatch && (
        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-[10px] bg-accent-soft px-3 py-2 text-[12px] text-accent-text">
          <span>
            库内已有 <strong className="font-mono">{ownedMatch.code}</strong>
            {" · "}当前版本：{[ownedMatch.size ? formatBytes(ownedMatch.size) : "", ...(ownedMatch.file_tags ?? [])].filter(Boolean).join(" / ") || "标准版"}
          </span>
          <span className="text-[11.5px] opacity-85">可直接离线中字或 4K 磁力洗版</span>
        </div>
      )}

      {/* Random Discover / Rankings / Playlist Inspector when search box is empty */}
      {!searched && !pendingImage && reverseResults === null && !reverseBusy && (
        <div className="mt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {([
                ["hot", "热门榜"],
                ["cnsub", "中字热榜"],
                ["weekly", "周榜"],
                ["top250", "TOP250"],
                ["top", "高分榜"],
                ["new", "最新发售"],
                ["fc2", "FC2 素人"],
                ["all", "随机探索"],
                ["list", "片单导入"],
              ] as ["hot" | "cnsub" | "weekly" | "top250" | "top" | "new" | "fc2" | "all" | "list", string][]).map(([k, lbl]) => (
                <button key={k} type="button" onClick={() => setDiscCat(k)}
                  className={`rounded-full px-2.5 py-0.5 text-[12px] transition-colors ${discCat === k ? "bg-accent text-accent-ink font-medium" : "text-muted hairline hover:text-ink"}`}>
                  {lbl}
                </button>
              ))}
            </div>
            {discCat !== "list" && (
              <button type="button" className="btn btn-ghost h-7 px-2 text-[12px] text-muted hover:text-ink"
                disabled={discoverQuery.isFetching} onClick={() => setDiscRound(r => r + 1)}>
                <ArrowsClockwiseIcon size={13} className={discoverQuery.isFetching ? "animate-spin" : ""} />换一批
              </button>
            )}
          </div>
          {discCat === "list" ? (
            <div className="mt-3">
              <form className="flex gap-2" onSubmit={e => {
                e.preventDefault();
                if (!playlistInput.trim()) return;
                setPlaylistTarget(playlistInput.trim());
                setPlaylistPage(1);
                setPlaylistItems([]);
              }}>
                <input className="field h-9 flex-1 font-mono text-[12.5px]" value={playlistInput}
                  onChange={e => setPlaylistInput(e.target.value)} placeholder="粘贴 JavDB 片单链接或 ID，如 https://javdb.com/lists/76vKe4" />
                <button type="submit" className="btn btn-primary h-9 shrink-0 px-3 text-[12.5px]" disabled={!playlistInput.trim() || playlistQuery.isFetching}>
                  {playlistQuery.isFetching ? "解析中…" : "解析片单"}
                </button>
              </form>
              {playlistQuery.isError && <ErrorState compact className="mt-3" error={playlistQuery.error} onRetry={() => playlistQuery.refetch()} />}
              {playlistQuery.data && (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-[10px] bg-surface/60 px-3 py-2 hairline">
                  <div className="min-w-0">
                    <p className="truncate text-[13px] font-semibold text-ink">{playlistQuery.data.list.name}</p>
                    <p className="text-[11.5px] text-faint tabular">
                      共 {playlistQuery.data.list.movies_count || playlistItems.length} 部 · 本页已入库 {playlistItems.filter(i => i.in_library).length}/{playlistItems.length}
                    </p>
                  </div>
                  {playlistItems.some(i => !i.in_library) && (
                    <button type="button" disabled={batchWishing}
                      onClick={() => {
                        const targets = playlistItems.filter(i => !i.in_library && !wished.has(i.code)).slice(0, 24);
                        if (!targets.length) { toast.info("本页未入库作品均已蹲守"); return; }
                        setBatchWishing(true);
                        void Promise.allSettled(targets.map(it =>
                          adult.wishlistAction({ action: "add", code: it.code, rule: "cnsub", auto_offline: true, title: it.title, cover_url: it.cover_url, actors: it.actors }),
                        )).then(() => {
                          setWished(s => { const n = new Set(s); targets.forEach(t => n.add(t.code)); return n; });
                          void client.invalidateQueries({ queryKey: ["adult-wishlist"] });
                          toast.success(`已将 ${targets.length} 部未入库作品加入等中字心愿单`);
                        }).finally(() => setBatchWishing(false));
                      }}
                      className="btn btn-line h-8 shrink-0 px-2.5 text-[12px]">
                      <ListBulletsIcon size={14} />{batchWishing ? "加入中…" : "未入库一键等中字"}
                    </button>
                  )}
                </div>
              )}
              {playlistItems.length > 0 && (
                <div className="mt-2.5 max-h-[48dvh] space-y-2.5 overflow-y-auto pr-0.5">
                  {playlistItems.map(rec => {
                    const isWished = wished.has(rec.code);
                    return (
                      <div key={rec.code} className="flex items-start gap-3 rounded-[12px] p-2.5 hairline">
                        <img src={externalCoverSrc(rec.cover_url)} alt="" loading="lazy" referrerPolicy="no-referrer"
                          onError={e => { if (rec.cover_url && e.currentTarget.src !== rec.cover_url) e.currentTarget.src = rec.cover_url; }}
                          className="aspect-[16/10] w-[104px] shrink-0 rounded-[8px] bg-surface object-cover hairline" />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center justify-between gap-1.5">
                            <div className="flex items-center gap-1.5">
                              <span className="rounded-[6px] bg-accent px-1.5 py-px font-mono text-[11px] font-semibold text-accent-ink">{rec.code}</span>
                              {rec.rating ? <span className="font-mono text-[11px] text-muted tabular">{rec.rating.toFixed(1)} 分</span> : null}
                              {rec.in_library && <span className="rounded-[6px] bg-accent-soft px-1.5 py-px text-[10.5px] font-medium text-accent-text">库内已有</span>}
                            </div>
                            <div className="flex items-center gap-1.5">
                              {!rec.in_library && (
                                <button type="button" disabled={isWished}
                                  onClick={() => {
                                    setWished(s => new Set(s).add(rec.code));
                                    void adult.wishlistAction({ action: "add", code: rec.code, rule: "cnsub", auto_offline: true, title: rec.title, cover_url: rec.cover_url, actors: rec.actors })
                                      .then(() => { void client.invalidateQueries({ queryKey: ["adult-wishlist"] }); toast.success("已加入心愿单", rec.code); });
                                  }}
                                  className="btn btn-line h-7 px-2 text-[11px]">
                                  {isWished ? "已蹲守" : "+ 等中字"}
                                </button>
                              )}
                              <button type="button" className="btn btn-primary h-7 px-2.5 text-[11px]"
                                onClick={() => { setQuery(rec.code); setSearched(rec.code); }}>
                                搜资源
                              </button>
                            </div>
                          </div>
                          <p className="mt-1 line-clamp-2 text-[12.5px] font-medium leading-snug text-ink">{rec.title || rec.code}</p>
                        </div>
                      </div>
                    );
                  })}
                  {playlistQuery.data?.has_more && (
                    <button type="button" disabled={playlistQuery.isFetching} onClick={() => setPlaylistPage(p => p + 1)}
                      className="btn btn-line h-9 w-full text-[12.5px]">
                      {playlistQuery.isFetching ? "加载中…" : "加载下一页"}
                    </button>
                  )}
                </div>
              )}
            </div>
          ) : (
            <>
          {discoverQuery.isPending && (
            <div className="mt-2.5 space-y-3">
              {Array.from({ length: 2 }, (_, i) => <div key={i} className="skeleton h-36 rounded-[12px]" />)}
            </div>
          )}
          {!discoverQuery.isPending && (discoverQuery.data?.items ?? []).length > 0 && (
            <div className="mt-2.5 max-h-[54dvh] space-y-3 overflow-y-auto pr-0.5">
              {(discoverQuery.data?.items ?? []).map((rec: AdultDiscoverItem) => {
                const allImgs = [rec.cover_url, ...(rec.samples ?? [])].filter(Boolean);
                const isWished = wished.has(rec.code);
                return (
                <div key={rec.code} className="rounded-[12px] p-3 hairline">
                  <div className="flex items-start gap-3">
                    <img src={externalCoverSrc(rec.cover_url)} alt="" loading="lazy" referrerPolicy="no-referrer"
                      onError={e => { if (rec.cover_url && e.currentTarget.src !== rec.cover_url) e.currentTarget.src = rec.cover_url; }}
                      onClick={() => setGallery({ images: allImgs, index: 0 })}
                      className="aspect-[16/10] w-[112px] shrink-0 cursor-pointer rounded-[8px] object-cover bg-surface hairline sm:w-[132px]" />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <span className="rounded-[6px] bg-accent px-1.5 py-px font-mono text-[11.5px] font-semibold text-accent-ink">{rec.code}</span>
                          {rec.rating ? <span className="font-mono text-[11.5px] text-muted tabular">{rec.rating.toFixed(1)} 分</span> : null}
                          {rec.in_library && <span className="rounded-[6px] bg-accent-soft px-1.5 py-px text-[10.5px] font-medium text-accent-text">库内已有</span>}
                        </div>
                        <div className="flex items-center gap-1.5">
                          {!rec.in_library && (
                            <button type="button" disabled={isWished}
                              onClick={() => {
                                setWished(s => new Set(s).add(rec.code));
                                void adult.wishlistAction({ action: "add", code: rec.code, rule: "cnsub", auto_offline: true, title: rec.title, cover_url: rec.cover_url, actors: rec.actors })
                                  .then(() => { void client.invalidateQueries({ queryKey: ["adult-wishlist"] }); toast.success("已加入心愿单", `${rec.code} · 等中字自动离线`); })
                                  .catch(e => { setWished(s => { const n = new Set(s); n.delete(rec.code); return n; }); toast.error("添加失败", e); });
                              }}
                              className={`btn h-7 shrink-0 px-2 text-[11.5px] ${isWished ? "btn-line text-accent-text" : "btn-line"}`}>
                              {isWished ? "已蹲守" : "+ 等中字"}
                            </button>
                          )}
                          <button type="button" className="btn btn-primary h-7 shrink-0 px-2.5 text-[11.5px]"
                            onClick={() => { setQuery(rec.code); setSearched(rec.code); }}>
                            搜资源
                          </button>
                        </div>
                      </div>
                      <p className="mt-1 line-clamp-2 text-[13px] font-medium leading-snug text-ink">{rec.title || rec.code}</p>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11.5px] text-faint tabular">
                        {(rec.actors ?? []).slice(0, 2).map(a => (
                          onFindActor ? (
                            <button key={a} type="button" onClick={() => onFindActor(a)}
                              className="text-accent-text hover:underline" title={`查看 ${a} 的其他作品`}>
                              {a}
                            </button>
                          ) : <span key={a}>{a}</span>
                        ))}
                        {rec.date && <span>· {rec.date}</span>}
                        {rec.runtime ? <span>· {rec.runtime}分钟</span> : null}
                        {rec.studio && <span>· {rec.studio}</span>}
                      </div>
                    </div>
                  </div>
                  {(rec.samples ?? []).length > 0 && (
                    <div className="mt-2.5 flex gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none]">
                      {(rec.samples ?? []).map((imgUrl, idx) => (
                        <img key={idx} src={externalCoverSrc(upgradeSampleUrl(imgUrl))} alt="" loading="lazy" referrerPolicy="no-referrer"
                          onError={e => { if (e.currentTarget.src !== imgUrl) e.currentTarget.src = imgUrl; }}
                          onClick={() => setGallery({ images: allImgs, index: idx + 1 })}
                          className="h-16 w-24 shrink-0 cursor-pointer rounded-[7px] object-cover bg-surface hairline transition-transform hover:scale-[1.03]" />
                      ))}
                    </div>
                  )}
                </div>
              ); })}
            </div>
          )}
          <AdultLightbox gallery={gallery} setGallery={setGallery} />
            </>
          )}
        </div>
      )}

      {searched && (
        <div className="mt-2.5 flex items-center justify-between gap-2">
          <button type="button" onClick={() => { setSearched(""); setQuery(""); setResFilter("all"); }}
            className="btn btn-ghost -ml-2 h-8 px-2.5 text-[12.5px] text-muted hover:text-ink">
            <CaretLeftIcon size={14} weight="bold" />返回片荒推荐
          </button>
          <span className="truncate font-mono text-[11.5px] text-faint">当前搜索：{searched}</span>
        </div>
      )}

      {rawItems.length > 0 && (
        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5">
            {([["all", "全部"], ["中字", "仅看中字"], ["4K", "4K"], ["破解无码", "破解/无码"]] as [ResFilter, string][]).map(([k, lbl]) => (
              <button key={k} type="button" onClick={() => setResFilter(k)}
                className={`rounded-full px-2.5 py-0.5 text-[12px] transition-colors ${resFilter === k ? "bg-accent text-accent-ink font-medium" : "text-muted hairline hover:text-ink"}`}>
                {lbl}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1">
            {([["default", "综合"], ["seeders", "做种多"], ["size", "体积大"]] as [ResSort, string][]).map(([k, lbl]) => (
              <button key={k} type="button" onClick={() => setResSort(k)}
                className={`rounded-[7px] px-2 py-0.5 text-[11.5px] transition-colors ${resSort === k ? "bg-accent-soft font-medium text-accent-text" : "text-faint hover:text-ink"}`}>
                {lbl}
              </button>
            ))}
          </div>
        </div>
      )}

      {searched && searchQuery.isPending && (
        <ul className="mt-3 space-y-2">
          {Array.from({ length: 4 }, (_, i) => <li key={i} className="skeleton h-16 rounded-[12px]" style={{ opacity: 1 - i * 0.18 }} />)}
        </ul>
      )}
      {searched && searchQuery.isError && <ErrorState compact className="mt-3" error={searchQuery.error} onRetry={() => searchQuery.refetch()} />}
      {searched && !searchQuery.isPending && !searchQuery.isError && items.length === 0 && (
        <p className="mt-8 text-center text-[13.5px] text-muted">没有符合当前条件的「{searched}」资源。</p>
      )}
      {items.length > 0 && (
        <div className="mt-3 max-h-[50dvh] overflow-y-auto pr-0.5">
          <ul className="space-y-1.5">
            {items.slice(0, 35).map((item, idx) => {
              const isSaving = saving.has(item.id);
              const isDone = done.has(item.id);
              const isTopPick = idx === 0 && (item.quality_score ?? 0) >= 400;
              return (
                <li key={item.id} className="flex items-center gap-3 rounded-[12px] px-2.5 py-2 hover:bg-[var(--hover)]">
                  {item.cover && <AdultResourceThumb src={item.cover} />}
                  <div className="min-w-0 flex-1">
                    <p className="line-clamp-2 break-words [overflow-wrap:anywhere] text-[13.5px] font-medium leading-snug text-ink">{item.title}</p>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11.5px] text-faint tabular">
                      {isTopPick && (
                        <span className="rounded-[6px] bg-accent px-1.5 py-px text-[10.5px] font-semibold text-accent-ink">优选</span>
                      )}
                      {item.owned && (
                        <span className="rounded-[6px] bg-amber-500/15 px-1.5 py-px text-[11px] font-medium text-amber-500">{item.owned}</span>
                      )}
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
                    {isDone ? <><CheckIcon size={14} weight="bold" />已添加</> : isSaving ? "提交中…" : <><CloudArrowDownIcon size={14} />{item.owned ? "洗版" : "离线"}</>}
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
      </div>
    </Sheet>
  );
}

type OrganizeTab = "folders" | "duplicates" | "rename" | "strm";

export function AdultOrganizeSheet({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const isAdmin = useSession(s => checkIsAdmin(s.me));
  const [tab, setTab] = useState<OrganizeTab>("folders");
  const [flatten, setFlatten] = useState(true);
  const [byActor, setByActor] = useState(true);
  const [withActor, setWithActor] = useState(true);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [strmMode, setStrmMode] = useState<"cloud" | "local">("cloud");
  const [strmLocalDir, setStrmLocalDir] = useState("/opt/strm");
  const [strmWithNfo, setStrmWithNfo] = useState(true);
  const [strmResult, setStrmResult] = useState<{ exported: number; target: string } | null>(null);
  const [confirmRotate, setConfirmRotate] = useState(false);

  const orgQuery = useQuery({
    queryKey: ["adult-organize-plan", flatten, byActor],
    queryFn: () => adult.organizePlan(flatten, byActor),
    enabled: tab === "folders",
    staleTime: 0,
  });
  const dupQuery = useQuery({
    queryKey: ["adult-duplicates"],
    queryFn: () => adult.duplicates(),
    enabled: tab === "duplicates",
    staleTime: 0,
  });
  const renameQuery = useQuery({
    queryKey: ["adult-rename-plan", withActor],
    queryFn: () => adult.renamePlan(withActor),
    enabled: tab === "rename",
    staleTime: 0,
  });

  const orgSteps: AdultOrganizeStep[] = orgQuery.data?.steps ?? [];
  const dupGroups: AdultItem[][] = dupQuery.data?.groups ?? [];
  const renameSteps: AdultRenameStep[] = renameQuery.data?.steps ?? [];

  const applyOrganize = async (): Promise<void> => {
    if (!orgSteps.length || busy) return;
    setBusy(true);
    try {
      const r = await adult.organizeApply(orgSteps);
      toast.success(`已完成 ${r.done} 项目录整理`, r.errors?.length ? `有 ${r.errors.length} 项跳过` : undefined);
      onDone();
      void orgQuery.refetch();
    } catch (e) { toast.error("目录整理失败", e); } finally { setBusy(false); }
  };

  const applyRename = async (): Promise<void> => {
    if (!renameSteps.length || busy) return;
    setBusy(true);
    try {
      const r = await adult.renameApply(renameSteps);
      toast.success(`已整理 ${r.done} 个文件命名`, r.errors?.length ? `有 ${r.errors.length} 项跳过` : undefined);
      onDone();
      void renameQuery.refetch();
    } catch (e) { toast.error("重命名失败", e); } finally { setBusy(false); }
  };

  const [confirmDedupAll, setConfirmDedupAll] = useState(false);
  const [dedupBusy, setDedupBusy] = useState<{ done: number; total: number } | null>(null);
  const dupToRemove = useMemo(() => dupGroups.flatMap(g => g.slice(1)), [dupGroups]);

  const removeDup = async (item: AdultItem): Promise<void> => {
    setDeleting(item.key);
    try {
      await adult.remove(item.key);
      toast.success("已删除重复版本", item.name);
      onDone();
      void dupQuery.refetch();
    } catch (e) { toast.error("删除失败", e); } finally { setDeleting(null); }
  };

  const dedupAll = async (): Promise<void> => {
    if (!dupToRemove.length || dedupBusy) return;
    if (!confirmDedupAll) { setConfirmDedupAll(true); return; }
    setConfirmDedupAll(false);
    setDedupBusy({ done: 0, total: dupToRemove.length });
    let ok = 0;
    let fail = 0;
    for (let i = 0; i < dupToRemove.length; i++) {
      try {
        await adult.remove(dupToRemove[i].key);
        ok++;
      } catch {
        fail++;
      }
      setDedupBusy({ done: i + 1, total: dupToRemove.length });
    }
    setDedupBusy(null);
    onDone();
    void dupQuery.refetch();
    if (fail > 0) toast.info(`一键去重完成：清理 ${ok} 份，失败 ${fail} 份`);
    else toast.success("一键去重完成", `共清理 ${ok} 份重复影片`);
  };

  const exportStrm = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await adult.strmExport(strmMode, strmMode === "local" ? strmLocalDir.trim() : undefined, strmWithNfo);
      setStrmResult({ exported: r.exported, target: r.target });
      toast.success(`已导出 ${r.exported} 个 STRM 直连`, r.target);
    } catch (e) { toast.error("导出 STRM 失败", e); } finally { setBusy(false); }
  };

  const rotateStrm = async (): Promise<void> => {
    if (!confirmRotate) { setConfirmRotate(true); return; }
    setConfirmRotate(false);
    setBusy(true);
    try {
      await adult.strmRotate();
      toast.info("已重置直连令牌", "所有旧 STRM 与外部播放链接已立即失效");
    } catch (e) { toast.error("重置失败", e); } finally { setBusy(false); }
  };

  return (
    <Sheet open onClose={onClose} width={660} title="私密片库整理"
      footer={tab === "folders" ? (
        <>
          <div className="mr-auto flex flex-wrap items-center gap-3 text-[12.5px]">
            <label className="flex cursor-pointer items-center gap-1.5">
              <button type="button" role="switch" aria-checked={flatten} className="switch" onClick={() => setFlatten(v => !v)} aria-label="单视频目录扁平化" />
              扁平化单视频目录
            </label>
            <label className="flex cursor-pointer items-center gap-1.5">
              <button type="button" role="switch" aria-checked={byActor} className="switch" onClick={() => setByActor(v => !v)} aria-label="按演员自动归档" />
              按演员归档
            </label>
          </div>
          <button className="btn btn-primary" disabled={!orgSteps.length || busy} onClick={() => void applyOrganize()}>
            {busy ? "整理中…" : `应用 ${orgSteps.length} 项整理`}
          </button>
        </>
      ) : tab === "rename" ? (
        <>
          <label className="mr-auto flex cursor-pointer items-center gap-2 text-[13px]">
            <button type="button" role="switch" aria-checked={withActor} className="switch" onClick={() => setWithActor(v => !v)} aria-label="包含演员名" />
            带演员名前缀
          </label>
          <button className="btn btn-primary" disabled={!renameSteps.length || busy} onClick={() => void applyRename()}>
            {busy ? "整理中…" : `应用 ${renameSteps.length} 项改名`}
          </button>
        </>
      ) : tab === "duplicates" && dupToRemove.length > 0 ? (
        <>
          <button type="button" className="btn btn-ghost" disabled={!!dedupBusy} onClick={() => { setConfirmDedupAll(false); onClose(); }}>关闭</button>
          <button type="button" disabled={!!dedupBusy} onClick={() => void dedupAll()}
            className={`btn ml-auto ${confirmDedupAll ? "bg-danger text-white hover:opacity-90" : "btn-primary"}`}>
            <TrashIcon size={14} />
            {dedupBusy
              ? `正在去重 ${dedupBusy.done} / ${dedupBusy.total}…`
              : confirmDedupAll
                ? `确认删除 ${dupToRemove.length} 份重复版本`
                : `一键去重（删 ${dupToRemove.length} 份，各留推荐项）`}
          </button>
        </>
      ) : tab === "strm" ? (
        <>
          <button type="button" onClick={() => void rotateStrm()} disabled={busy}
            className={`btn mr-auto text-[12.5px] ${confirmRotate ? "bg-danger text-white" : "btn-ghost text-muted hover:text-danger"}`}>
            {confirmRotate ? "确认吊销旧令牌" : "重置直连令牌"}
          </button>
          <button type="button" className="btn btn-primary" disabled={busy || (strmMode === "local" && !strmLocalDir.trim())} onClick={() => void exportStrm()}>
            <BroadcastIcon size={15} />{busy ? "导出中…" : "导出 STRM"}
          </button>
        </>
      ) : undefined}>

      <div className="mb-4 flex flex-wrap gap-1.5 border-b border-line pb-3">
        {([
          ["folders", "目录扁平化与归档", FolderSimpleIcon],
          ["duplicates", `同番号去重${dupGroups.length ? ` (${dupGroups.length})` : ""}`, CopyIcon],
          ["rename", "按番号命名", SparkleIcon],
          ["strm", "STRM 直连", BroadcastIcon],
        ] as [OrganizeTab, string, typeof FolderSimpleIcon][]).map(([k, label, Icon]) => (
          <button key={k} type="button" onClick={() => setTab(k)}
            className={`inline-flex items-center gap-1.5 rounded-[10px] px-3 py-1.5 text-[13px] transition-colors ${tab === k ? "bg-accent text-accent-ink font-medium" : "text-muted hover:text-ink"}`}>
            <Icon size={14} />{label}
          </button>
        ))}
      </div>

      {tab === "folders" && (
        <>
          {orgQuery.isPending && <div className="skeleton h-32 rounded-[12px]" />}
          {orgQuery.isError && <ErrorState compact error={orgQuery.error} onRetry={() => orgQuery.refetch()} />}
          {!orgQuery.isPending && !orgQuery.isError && orgSteps.length === 0 && (
            <p className="py-8 text-center text-[13.5px] text-muted">当前目录结构已经很整齐，没有待扁平化或待归档的项目。</p>
          )}
          {orgSteps.length > 0 && (
            <ul className="max-h-[48dvh] divide-y divide-line overflow-y-auto text-[12.5px]">
              {orgSteps.map((st, idx) => (
                <li key={`${st.kind}-${st.key}-${idx}`} className="py-2.5">
                  <div className="flex items-center gap-1.5">
                    <span className={`rounded-[6px] px-1.5 py-px text-[11px] font-medium ${st.kind === "flatten" ? "bg-accent-soft text-accent-text" : "text-muted hairline"}`}>
                      {st.kind === "flatten" ? "扁平化" : `归入 ${st.to_dir.split("/").pop()}`}
                    </span>
                    <span className="truncate font-mono text-faint">{st.from_name}</span>
                  </div>
                  <p className="mt-1 truncate font-mono text-[12px] text-ink">→ {st.to_dir}/{st.to_name}</p>
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      {tab === "duplicates" && (
        <>
          {dupQuery.isPending && <div className="skeleton h-32 rounded-[12px]" />}
          {dupQuery.isError && <ErrorState compact error={dupQuery.error} onRetry={() => dupQuery.refetch()} />}
          {!dupQuery.isPending && !dupQuery.isError && dupGroups.length === 0 && (
            <p className="py-8 text-center text-[13.5px] text-muted">没有检测到同番号重复影片。</p>
          )}
          {dupGroups.length > 0 && (
            <div className="max-h-[52dvh] space-y-3 overflow-y-auto pr-0.5">
              {dupGroups.map(group => (
                <div key={group[0].code} className="rounded-[12px] p-3 hairline">
                  <p className="font-mono text-[13px] font-semibold text-ink">{group[0].code} <span className="font-sans text-[12px] font-normal text-faint">共 {group.length} 份</span></p>
                  <ul className="mt-2 space-y-2">
                    {group.map((it, idx) => (
                      <li key={it.key} className="flex items-center justify-between gap-2 rounded-[10px] bg-surface/60 px-2.5 py-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {idx === 0 && <span className="rounded-[6px] bg-accent px-1.5 py-px text-[10.5px] font-medium text-accent-ink">推荐保留</span>}
                            {(it.file_tags ?? []).map(t => (
                              <span key={t} className="rounded-[6px] px-1.5 py-px text-[10.5px] text-muted hairline">{t}</span>
                            ))}
                            {it.size ? <span className="text-[11.5px] text-faint tabular">{formatBytes(it.size)}</span> : null}
                          </div>
                          <p className="mt-1 truncate font-mono text-[11.5px] text-muted">{it.path}</p>
                        </div>
                        <button type="button" disabled={deleting === it.key} onClick={() => void removeDup(it)}
                          className="btn btn-ghost h-8 shrink-0 px-2.5 text-[12px] text-danger hover:bg-danger/10">
                          <TrashIcon size={14} />{deleting === it.key ? "删除中…" : "删除"}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {tab === "rename" && (
        <>
          {renameQuery.isPending && <div className="skeleton h-32 rounded-[12px]" />}
          {renameQuery.isError && <ErrorState compact error={renameQuery.error} onRetry={() => renameQuery.refetch()} />}
          {!renameQuery.isPending && !renameQuery.isError && renameSteps.length === 0 && (
            <p className="py-8 text-center text-[13.5px] text-muted">所有已识别番号的文件命名都已经很规范，无需改动。</p>
          )}
          {renameSteps.length > 0 && (
            <ul className="max-h-[48dvh] divide-y divide-line overflow-y-auto text-[12.5px]">
              {renameSteps.map(st => (
                <li key={st.dir + "/" + st.old_name} className="py-2.5">
                  <p className="truncate font-mono text-faint line-through">{st.old_name}</p>
                  <p className="mt-0.5 truncate font-mono font-medium text-accent-text">{st.new_name}</p>
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      {tab === "strm" && (
        <div className="space-y-4">
          <p className="text-[12.5px] leading-relaxed text-muted">
            为当前扩展空间全部影片生成隔离直连的 <span className="font-mono">.strm</span> 文件（走本地 HLS 中继并受独立高熵令牌保护），可直接供独立 Emby、Infuse 或 VidHub 挂载秒播。
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => setStrmMode("cloud")}
              className={`rounded-[10px] px-3 py-2 text-[12.5px] transition-colors ${strmMode === "cloud" ? "bg-accent text-accent-ink font-medium" : "bg-surface text-muted hairline hover:text-ink"}`}>
              导出到网盘 /_strm 目录
            </button>
            {isAdmin && (
              <button type="button" onClick={() => setStrmMode("local")}
                className={`rounded-[10px] px-3 py-2 text-[12.5px] transition-colors ${strmMode === "local" ? "bg-accent text-accent-ink font-medium" : "bg-surface text-muted hairline hover:text-ink"}`}>
                导出到服务器本地目录
              </button>
            )}
          </div>
          {strmMode === "local" && isAdmin && (
            <div>
              <label className="block text-[12px] text-muted">本地导出路径（将按演员建子目录）</label>
              <input className="field mt-1.5 h-10 font-mono text-[13px]" value={strmLocalDir}
                onChange={e => setStrmLocalDir(e.target.value)} placeholder="/opt/strm" />
            </div>
          )}
          <label className="flex cursor-pointer items-center gap-2 text-[13px]">
            <button type="button" role="switch" aria-checked={strmWithNfo} className="switch"
              onClick={() => setStrmWithNfo(v => !v)} aria-label="附带导出 NFO 元数据" />
            同时写入 Emby / Jellyfin 兼容 .nfo 元数据
          </label>
          {strmResult && (
            <div className="rounded-[12px] bg-accent-soft p-3 text-[12.5px] text-accent-text">
              已导出 <span className="font-mono font-semibold tabular">{strmResult.exported}</span> 部影片至 <span className="font-mono">{strmResult.target}</span>
            </div>
          )}
        </div>
      )}
    </Sheet>
  );
}

export function AdultFollowsSheet({ onClose, onSearchCode }: {
  onClose: () => void; onSearchCode: (code: string) => void;
}) {
  const client = useQueryClient();
  const [tab, setTab] = useState<"wishlist" | "follows">("wishlist");
  const [draft, setDraft] = useState("");
  const [wishCode, setWishCode] = useState("");
  const [wishRule, setWishRule] = useState<AdultWishRule>("cnsub");
  const [wishAuto, setWishAuto] = useState(true);
  const [busy, setBusy] = useState(false);

  const followsQuery = useQuery({
    queryKey: ["adult-follows"],
    queryFn: () => adult.follows(),
    staleTime: 60_000,
  });
  const wishlistQuery = useQuery({
    queryKey: ["adult-wishlist"],
    queryFn: () => adult.wishlist(),
    staleTime: 30_000,
  });
  const follows: AdultFollow[] = followsQuery.data?.follows ?? [];
  const wishes: AdultWishItem[] = wishlistQuery.data?.items ?? [];

  const act = async (actor: string, action: "add" | "remove" | "check"): Promise<void> => {
    setBusy(true);
    try {
      const res = await adult.followAction(actor, action);
      client.setQueryData(["adult-follows"], res);
      if (action === "add") { setDraft(""); toast.success(`已订阅「${actor}」`, "已拉取近期新作"); }
      if (action === "remove") toast.info(`已取消订阅「${actor}」`);
      if (action === "check") toast.success("已检查全部关注演员的新作");
    } catch (e) { toast.error("操作失败", e); } finally { setBusy(false); }
  };

  const wishAct = async (payload: Parameters<typeof adult.wishlistAction>[0]): Promise<void> => {
    setBusy(true);
    try {
      const res = await adult.wishlistAction(payload);
      client.setQueryData(["adult-wishlist"], res);
      if (payload.action === "add") {
        setWishCode("");
        toast.success("已加入心愿单", `${payload.code} 将在匹配规则后自动推送离线`);
      } else if (payload.action === "remove") {
        toast.info("已移出心愿单");
      } else if (payload.action === "check") {
        toast.success("已完成心愿单巡检");
      }
    } catch (e) { toast.error("心愿单操作失败", e); } finally { setBusy(false); }
  };

  const ruleLabel = (r: AdultWishRule): string => r === "cnsub" ? "等中字" : r === "uncensored" ? "等破解/无码" : "任意高清";
  const statusLabel = (st: AdultWishItem["status"]): [string, string] => {
    if (st === "completed") return ["已入库", "bg-accent text-accent-ink"];
    if (st === "queued") return ["已推离线", "bg-accent-soft text-accent-text"];
    return ["等待出种", "text-muted hairline"];
  };

  return (
    <Sheet open onClose={onClose} width={680} title="订阅与心愿单"
      footer={tab === "wishlist" && wishes.length > 0 ? (
        <button type="button" className="btn btn-line" disabled={busy} onClick={() => void wishAct({ action: "check" })}>
          <ArrowsClockwiseIcon size={15} className={busy ? "animate-spin" : ""} />{busy ? "巡检中…" : "立即巡检心愿单"}
        </button>
      ) : tab === "follows" && follows.length > 0 ? (
        <button type="button" className="btn btn-line" disabled={busy} onClick={() => void act("", "check")}>
          <BellIcon size={15} />{busy ? "检查中…" : "立即检查新作"}
        </button>
      ) : undefined}>

      <div className="mb-4 flex gap-1.5 border-b border-line pb-3">
        <button type="button" onClick={() => setTab("wishlist")}
          className={`inline-flex items-center gap-1.5 rounded-[10px] px-3 py-1.5 text-[13px] transition-colors ${tab === "wishlist" ? "bg-accent text-accent-ink font-medium" : "text-muted hover:text-ink"}`}>
          <HeartIcon size={14} weight={tab === "wishlist" ? "fill" : "regular"} />心愿单（等中字 / 破解）
          {wishes.length > 0 && <span className="font-mono text-[11px] tabular">({wishes.length})</span>}
        </button>
        <button type="button" onClick={() => setTab("follows")}
          className={`inline-flex items-center gap-1.5 rounded-[10px] px-3 py-1.5 text-[13px] transition-colors ${tab === "follows" ? "bg-accent text-accent-ink font-medium" : "text-muted hover:text-ink"}`}>
          <BellIcon size={14} weight={tab === "follows" ? "fill" : "regular"} />演员追新
          {follows.length > 0 && <span className="font-mono text-[11px] tabular">({follows.length})</span>}
        </button>
      </div>

      {tab === "wishlist" && (
        <>
          <p className="mb-3 text-[12px] text-muted">
            单部尚未出中字或破解的番号可加入心愿单，后台每 6 小时自动匹配优选磁力并推送 115 离线下载。
          </p>
          <form className="flex flex-col gap-2 sm:flex-row sm:items-center"
            onSubmit={e => { e.preventDefault(); if (wishCode.trim() && !busy) void wishAct({ action: "add", code: wishCode.trim(), rule: wishRule, auto_offline: wishAuto }); }}>
            <input className="field h-10 flex-1 font-mono text-[13.5px]" value={wishCode} onChange={e => setWishCode(e.target.value)}
              placeholder="输入番号如 SONE-520…" aria-label="心愿单番号" />
            <div className="flex items-center gap-1.5">
              <select className="field h-10 w-auto px-2.5 text-[12.5px]" value={wishRule} onChange={e => setWishRule(e.target.value as AdultWishRule)} aria-label="等待规则">
                <option value="cnsub">等中字</option>
                <option value="uncensored">等破解无码</option>
                <option value="hd">任意高清</option>
              </select>
              <label className="flex shrink-0 cursor-pointer items-center gap-1.5 px-1 text-[12px] text-muted">
                <button type="button" role="switch" aria-checked={wishAuto} className="switch" onClick={() => setWishAuto(v => !v)} aria-label="自动离线" />
                自动离线
              </label>
              <button type="submit" className="btn btn-primary h-10 shrink-0 px-3.5" disabled={!wishCode.trim() || busy}>
                <PlusIcon size={15} />蹲守
              </button>
            </div>
          </form>

          {wishlistQuery.isPending && <div className="mt-4 skeleton h-28 rounded-[12px]" />}
          {!wishlistQuery.isPending && wishes.length === 0 && (
            <p className="py-8 text-center text-[13.5px] text-muted">心愿单还是空的。遇到还没出中字或破解的番号，点「+ 等中字」即可自动蹲守。</p>
          )}
          {wishes.length > 0 && (
            <div className="mt-4 max-h-[50dvh] space-y-2.5 overflow-y-auto pr-0.5">
              {wishes.map(w => {
                const [stText, stCls] = statusLabel(w.status);
                return (
                  <div key={w.code} className="flex items-start gap-3 rounded-[12px] p-2.5 hairline">
                    {w.cover_url && (
                      <img src={externalCoverSrc(w.cover_url)} alt="" loading="lazy" referrerPolicy="no-referrer"
                        onError={e => { if (w.cover_url && e.currentTarget.src !== w.cover_url) e.currentTarget.src = w.cover_url; }}
                        className="aspect-[16/10] w-20 shrink-0 rounded-[8px] object-cover bg-surface hairline" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono text-[12.5px] font-semibold text-ink">{w.code}</span>
                        <span className={`rounded-[6px] px-1.5 py-px text-[10.5px] font-medium ${stCls}`}>{stText}</span>
                        <span className="rounded-[6px] px-1.5 py-px text-[10.5px] text-muted hairline">{ruleLabel(w.rule)}</span>
                      </div>
                      {w.title && <p className="mt-0.5 line-clamp-1 text-[12.5px] text-muted">{w.title}</p>}
                      {w.matched_title && <p className="mt-0.5 truncate font-mono text-[11px] text-accent-text">命中：{w.matched_title}</p>}
                      {w.last_error && <p className="mt-0.5 truncate text-[11px] text-danger">{w.last_error}</p>}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button type="button" className="btn btn-line h-7 px-2 text-[11.5px]" onClick={() => { onClose(); onSearchCode(w.code); }}>
                        搜资源
                      </button>
                      <button type="button" className="icon-btn size-7 text-faint hover:text-danger" aria-label="移出心愿单"
                        onClick={() => void wishAct({ action: "remove", code: w.code })}>
                        <TrashIcon size={14} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}

      {tab === "follows" && (
        <>
          <p className="mb-3 text-[12px] text-muted">服务端后台每 6 小时自动巡检关注演员新作，有未入库新片会在顶部铃铛与「追更上新」自动提醒。</p>
          <form className="flex gap-2" onSubmit={e => { e.preventDefault(); if (draft.trim() && !busy) void act(draft.trim(), "add"); }}>
            <input className="field h-10 text-[14px]" value={draft} onChange={e => setDraft(e.target.value)}
              placeholder="输入中文或日文演员名（如 八掛うみ、河北彩花）…" />
            <button type="submit" className="btn btn-primary h-10 shrink-0 px-4" disabled={!draft.trim() || busy}>
              <UserPlusIcon size={15} />订阅
            </button>
          </form>

          {followsQuery.isPending && <div className="mt-4 skeleton h-28 rounded-[12px]" />}
          {!followsQuery.isPending && follows.length === 0 && (
            <p className="py-8 text-center text-[13.5px] text-muted">还没有订阅任何演员。订阅后可随时一键检查新作并联动找资源离线。</p>
          )}
          {follows.length > 0 && (
            <div className="mt-4 max-h-[52dvh] space-y-4 overflow-y-auto pr-0.5">
              {follows.map(f => {
                const unseen = (f.releases ?? []).filter(r => !r.in_library);
                return (
                  <div key={f.actor} className="rounded-[12px] p-3 hairline">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <img src={adultActorAvatarSrc(f.actor)} alt="" loading="lazy"
                          onError={e => { e.currentTarget.style.display = "none"; }}
                          className="size-7 shrink-0 rounded-full object-cover bg-surface hairline" />
                        <span className="text-[14px] font-semibold text-ink">{f.actor}</span>
                        <span className="text-[12px] text-faint tabular">{unseen.length} 部未入库</span>
                      </div>
                      <button type="button" className="btn btn-ghost h-7 px-2 text-[12px] text-faint hover:text-danger"
                        onClick={() => void act(f.actor, "remove")}>取消订阅</button>
                    </div>
                    {unseen.length > 0 ? (
                      <div className="mt-2.5 grid grid-cols-2 gap-2 sm:grid-cols-4">
                        {unseen.slice(0, 4).map(r => (
                          <div key={r.code} className="flex flex-col rounded-[10px] bg-surface/60 p-2 hairline">
                            <div className="flex items-center justify-between gap-1">
                              <span className="font-mono text-[11.5px] font-semibold text-accent-text">{r.code}</span>
                              {r.date && <span className="text-[10.5px] text-faint tabular">{r.date.slice(5)}</span>}
                            </div>
                            <p className="mt-1 line-clamp-2 text-[11.5px] leading-snug text-muted">{r.title || r.code}</p>
                            <div className="mt-2 flex gap-1">
                              <button type="button" className="btn btn-line h-7 flex-1 px-1.5 text-[11px]"
                                onClick={() => { onClose(); onSearchCode(r.code); }}>
                                找资源
                              </button>
                              <button type="button" className="btn btn-ghost h-7 shrink-0 px-1.5 text-[11px] text-accent-text hover:bg-accent-soft"
                                title="加入心愿单等中字"
                                onClick={() => void wishAct({ action: "add", code: r.code, rule: "cnsub", auto_offline: true, title: r.title, cover_url: r.cover_url, actors: [f.actor] })}>
                                +等中字
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="mt-2 text-[12px] text-faint">近期发售作品都已在你的片库里，或点下方「立即检查新作」刷新。</p>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </Sheet>
  );
}

export function AdultDetailSheet({ opening, item, allItems, actorGroups, onPlay, onSelectRelated, onFindActor, onSearchCode, onFilterTag, onOpenPlaylist, onClose, onUpdated }: {
  opening: boolean; item: AdultItem; allItems: AdultItem[]; actorGroups?: AdultActorCard[]; onPlay: (item: AdultItem, at?: number) => void;
  onSelectRelated: (next: AdultItem) => void; onFindActor?: (actor: string) => void;
  onSearchCode?: (code: string) => void;
  onFilterTag?: (tag: { kind: "studio" | "series" | "genre"; value: string }) => void;
  onOpenPlaylist?: (listId: string) => void;
  onClose: () => void; onUpdated: () => void;
}) {
  const client = useQueryClient();
  const [, navigate] = useLocation();
  const [scrapeQ, setScrapeQ] = useState(item.code || item.name);
  const [results, setResults] = useState<AdultMeta[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [binding, setBinding] = useState(false);
  const [starred, setStarred] = useState(!!item.starred);
  const [bookmarks, setBookmarks] = useState<AdultBookmark[]>(item.bookmarks ?? []);
  const [bmTime, setBmTime] = useState("");
  const [bmLabel, setBmLabel] = useState("");
  const [subOpen, setSubOpen] = useState(false);
  const [subHits, setSubHits] = useState<AdultSubtitleHit[] | null>(null);
  const [subLoading, setSubLoading] = useState(false);
  const [savingSub, setSavingSub] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewData, setPreviewData] = useState<AdultSubtitlePreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [mpvOpen, setMpvOpen] = useState(false);
  const [mpvData, setMpvData] = useState<AdultMPVLinks | null>(null);
  const [mpvLoading, setMpvLoading] = useState(false);
  const [plotExpanded, setPlotExpanded] = useState(false);
  const [trailerOpen, setTrailerOpen] = useState(false);
  const [reviewsOpen, setReviewsOpen] = useState(false);
  const [gallery, setGallery] = useState<{ images: string[]; index: number } | null>(null);

  const reviewsQuery = useQuery({
    queryKey: ["adult-reviews", item.key, item.javdb_id, item.code],
    queryFn: () => adult.reviews({ key: item.key, code: item.code, javdb_id: item.javdb_id }),
    enabled: reviewsOpen && !!(item.code || item.javdb_id),
    staleTime: 30 * 60_000,
    retry: false,
  });

  const enrichQuery = useQuery({
    queryKey: ["adult-enrich", item.key],
    queryFn: async () => {
      const res = await adult.enrichItem(item.key);
      if ((res.item?.samples?.length ?? 0) > 0 || (res.item?.plot && !item.plot)) {
        onUpdated();
      }
      return res;
    },
    enabled: !!item.code && (!item.samples || item.samples.length === 0),
    staleTime: 30 * 60_000,
    retry: false,
  });

  const displayItem = useMemo<AdultItem>(() => {
    const enriched = enrichQuery.data?.item;
    if (!enriched) return item;
    return {
      ...item,
      plot: item.plot || enriched.plot,
      samples: item.samples?.length ? item.samples : enriched.samples,
      trailer_url: item.trailer_url || enriched.trailer_url,
      rating: item.rating || enriched.rating,
      genres: item.genres?.length ? item.genres : enriched.genres,
      studio: item.studio || enriched.studio,
      series: item.series || enriched.series,
    };
  }, [item, enrichQuery.data]);

  const mobile=useContext(PrivatePhone);
  const showScenes=!mobile || (!mobile.privacy.incognito && !mobile.covered);
  const sbQuery = useQuery({
    enabled:showScenes,
    queryKey: ["adult-storyboard", item.key],
    queryFn: ctx => mobile?adult.storyboard(item.key,ctx.signal):adult.storyboard(item.key),
    staleTime: 10 * 60_000,
    refetchInterval: q => (q.state.data?.pending ? 3000 : false),
  });

  const related = useMemo(() => {
    const actorExpanded = new Set<string>(displayItem.actors ?? []);
    if (actorGroups && actorGroups.length > 0) {
      for (const grp of actorGroups) {
        const names = new Set([grp.name, ...(grp.match_names ?? []), ...(grp.aliases ?? [])]);
        if ((displayItem.actors ?? []).some(a => names.has(a))) {
          for (const n of names) actorExpanded.add(n);
        }
      }
    }
    const genreSet = new Set(displayItem.genres ?? []);
    const scored: { it: AdultItem; score: number; reason: string }[] = [];
    for (const cand of allItems) {
      if (cand.key === displayItem.key) continue;
      let score = 0;
      let reason = "";
      if (displayItem.series && cand.series === displayItem.series) {
        score += 50;
        reason = "同系列";
      }
      if ((cand.actors ?? []).some(a => actorExpanded.has(a))) {
        score += 40;
        if (!reason) reason = "同主演";
      }
      if (displayItem.studio && cand.studio === displayItem.studio) {
        score += 12;
        if (!reason) reason = "同片商";
      }
      if (genreSet.size > 0 && (cand.genres ?? []).length > 0) {
        let shared = 0;
        for (const g of cand.genres ?? []) {
          if (genreSet.has(g)) shared++;
        }
        if (shared > 0) {
          score += Math.min(24, shared * 6);
          if (!reason) reason = "相似题材";
        }
      }
      if (score >= 12) {
        scored.push({ it: cand, score, reason });
      }
    }
    scored.sort((a, b) =>
      b.score - a.score
      || (b.it.rating ?? 0) - (a.it.rating ?? 0)
      || (b.it.at ?? 0) - (a.it.at ?? 0),
    );
    return scored.slice(0, 10);
  }, [allItems, displayItem, actorGroups]);

  const playAt = (at?: number): void => {
    if (!opening) onPlay(item, at);
  };

  const toggleStar = async (): Promise<void> => {
    const next = !starred;
    setStarred(next);
    try {
      await adult.star(item.key, next);
      onUpdated();
    } catch (e) {
      setStarred(!next);
      toast.error("收藏操作失败", e);
    }
  };

  const [savingBookmark, setSavingBookmark] = useState(false);
  const [timeError, setTimeError] = useState("");
  const readTime = () => {
    const sec = bookmarkSeconds(bmTime, displayItem.dur || sbQuery.data?.dur);
    setTimeError(sec === null ? "请输入片长内的时间，例如 01:15" : "");
    return sec;
  };
  const addBookmark = async (): Promise<void> => {
    const sec = readTime();
    if (sec === null || savingBookmark) return;
    if (bookmarks.some(b => b.at === sec)) {
      toast.info("该时间已有书签");
      return;
    }
    setSavingBookmark(true);
    const next = [...bookmarks, { at: sec, label: bmLabel.trim() || formatClock(sec) }].sort((a, b) => a.at - b.at);
    try {
      await adult.bookmarks({ key: item.key }, next);
      setBookmarks(next);
      setBmTime("");
      setBmLabel("");
      onUpdated();
    } catch (e) { toast.error("保存书签失败", e); }
    finally { setSavingBookmark(false); }
  };

  const removeBookmark = async (idx: number): Promise<void> => {
    if (savingBookmark) return;
    setSavingBookmark(true);
    const next = bookmarks.filter((_, i) => i !== idx);
    try {
      await adult.bookmarks({ key: item.key }, next);
      setBookmarks(next);
      onUpdated();
    } catch (e) { toast.error("删除书签失败", e); }
    finally { setSavingBookmark(false); }
  };

  const searchSubs = async (): Promise<void> => {
    const q = item.code || item.name;
    setSubOpen(true);
    setSubLoading(true);
    try {
      const r = await adult.searchSubtitles(q);
      setSubHits(r.items ?? []);
    } catch (e) {
      toast.error("字幕搜索失败", e);
      setSubHits([]);
    } finally { setSubLoading(false); }
  };

  const saveSub = async (hit: AdultSubtitleHit): Promise<void> => {
    setSavingSub(hit.url);
    try {
      const r = await adult.saveSubtitle(item.key, hit.url);
      toast.success("中文字幕已保存", r.name);
      setMpvData(null);
      void client.invalidateQueries({ queryKey: ["list"] });
      onUpdated();
    } catch (e) { toast.error("保存字幕失败", e); } finally { setSavingSub(null); }
  };

  const toggleSubPreview = async (hit: AdultSubtitleHit): Promise<void> => {
    if (previewUrl === hit.url) {
      setPreviewUrl(null);
      return;
    }
    setPreviewUrl(hit.url);
    setPreviewData(null);
    setPreviewLoading(true);
    try {
      const res = await adult.previewSubtitle(hit.url, item.runtime);
      setPreviewData(res);
    } catch (e) {
      toast.error("字幕预览失败", e);
      setPreviewUrl(null);
    } finally { setPreviewLoading(false); }
  };

  const toggleMpv = async (): Promise<void> => {
    if (mpvOpen) { setMpvOpen(false); return; }
    setMpvOpen(true);
    if (mpvData) return;
    setMpvLoading(true);
    try {
      const res = await adult.mpvLinks(item.key);
      setMpvData(res);
    } catch (e) {
      toast.error("获取外部播放链接失败", e);
      setMpvOpen(false);
    } finally { setMpvLoading(false); }
  };

  const copyText = (txt: string, label: string): void => {
    void navigator.clipboard?.writeText(txt).then(() => toast.success(`已复制${label}`)).catch(() => toast.info("请手动复制"));
  };

  const runSearch = async (): Promise<void> => {
    if (!scrapeQ.trim()) return;
    setSearching(true);
    try {
      const r = await adult.searchMeta(scrapeQ.trim());
      setResults(r.results);
      if (!r.results.length) toast.info("没有查到匹配番号", "可以换个番号格式再试");
    } catch (e) { toast.error("刮削查询失败", e); } finally { setSearching(false); }
  };

  const bindMeta = async (meta: AdultMeta): Promise<void> => {
    setBinding(true);
    try {
      await adult.setMeta(item.key, meta);
      toast.success("已更新影片信息", meta.code || meta.title);
      onUpdated();
      onClose();
    } catch (e) { toast.error("保存失败", e); } finally { setBinding(false); }
  };

  const coverRaw = displayItem.cover || displayItem.thumb || "";
  const coverSrc = adultImageSrc(coverRaw);
  const allGalleryImgs = useMemo(() => {
    const list: string[] = [];
    if (coverRaw) list.push(coverRaw);
    for (const s of displayItem.samples ?? []) {
      if (s) list.push(s);
    }
    return list;
  }, [coverRaw, displayItem.samples]);

  return (
    <Sheet open onClose={onClose} width={660} title={displayItem.code || displayItem.name}
      footer={<>
        <button className="btn btn-line h-11 max-sm:w-10 max-sm:px-0" title="所在目录" aria-label="所在目录" onClick={() => { onClose(); navigate(encodePath(displayItem.dir)); }}>
          <FolderOpenIcon size={18} /><span className="max-sm:hidden">所在目录</span>
        </button>
        <button className={`btn btn-line h-11 max-sm:w-10 max-sm:px-0 ${starred ? "text-amber-400" : ""}`} aria-label="收藏" aria-pressed={starred} onClick={() => void toggleStar()}>
          <StarIcon size={18} weight={starred ? "fill" : "regular"} /><span className="max-sm:hidden">{starred ? "已收藏" : "收藏"}</span>
        </button>
        {isInProgress(displayItem) && (
          <button className="btn btn-line h-11 max-sm:px-2" disabled={opening} title="从头播放" aria-label="从头播放" onClick={() => playAt(0)}>
            <ArrowCounterClockwiseIcon size={16} className="max-sm:hidden" /><span>从头<span className="max-sm:hidden">播放</span></span>
          </button>
        )}
        <button className="btn btn-primary h-11 flex-1 px-2 tabular" disabled={opening} onClick={() => playAt()}>
          <PlayIcon size={15} weight="fill" />{opening ? "打开中…" : isInProgress(displayItem) ? `继续 ${formatClock(displayItem.pos!)}` : "立即播放"}
        </button>
      </>}>

      {coverSrc && (
        <div className="mb-4 overflow-hidden rounded-[12px] bg-surface hairline">
          <img src={coverSrc} alt="" onClick={() => allGalleryImgs.length > 0 && setGallery({ images: allGalleryImgs, index: 0 })}
            className="thumb max-h-[260px] w-full cursor-pointer object-cover" />
        </div>
      )}

      <h3 className="text-[15.5px] font-semibold leading-snug text-ink">{displayItem.title || displayItem.name}</h3>
      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[12px] text-muted tabular">
        {displayItem.code && (
          <button type="button" onClick={() => copyText(displayItem.code, `番号 ${displayItem.code}`)}
            title="点击复制番号"
            className="inline-flex items-center gap-1 rounded-[6px] bg-accent px-1.5 py-px font-mono font-medium text-accent-ink hover:opacity-90">
            {displayItem.code}<CopyIcon size={11} />
          </button>
        )}
        {(displayItem.file_tags ?? []).map(tag => (
          <span key={tag} className={`rounded-[6px] px-1.5 py-px ${tag === "中字" ? "bg-accent-soft text-accent-text" : "hairline"}`}>{tag}</span>
        ))}
        {displayItem.date && <span>{displayItem.date}</span>}
        {displayItem.runtime ? <span>{displayItem.runtime} 分钟</span> : null}
        {displayItem.rating ? <span className="font-mono text-ink">{displayItem.rating.toFixed(1)} 分</span> : null}
        {displayItem.studio && (
          onFilterTag ? (
            <button type="button" onClick={() => onFilterTag({ kind: "studio", value: displayItem.studio! })}
              className="rounded-[6px] bg-surface px-1.5 py-px text-muted hairline transition-colors hover:border-[var(--accent)] hover:text-accent-text"
              title={`筛选片商：${displayItem.studio}`}>
              {displayItem.studio}
            </button>
          ) : <span>{displayItem.studio}</span>
        )}
        {displayItem.series && (
          onFilterTag ? (
            <button type="button" onClick={() => onFilterTag({ kind: "series", value: displayItem.series! })}
              className="rounded-[6px] bg-surface px-1.5 py-px text-muted hairline transition-colors hover:border-[var(--accent)] hover:text-accent-text"
              title={`筛选系列：${displayItem.series}`}>
              系列：{displayItem.series}
            </button>
          ) : <span>{displayItem.series}</span>
        )}
        {displayItem.size ? <span>{formatBytes(displayItem.size)}</span> : null}
      </div>
      {displayItem.actors && displayItem.actors.length > 0 && (
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[12.5px]">
          <span className="text-faint">主演：</span>
          {displayItem.actors.map(a => (
            <button key={a} type="button" onClick={() => onFindActor?.(a)}
              className="inline-flex items-center gap-1 rounded-full bg-surface px-2.5 py-0.5 text-[12px] text-ink hairline transition-colors hover:border-[var(--accent)] hover:text-accent-text"
              title={`查找 ${a} 的其他作品`}>
              {a}
            </button>
          ))}
        </div>
      )}
      {displayItem.genres && displayItem.genres.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {displayItem.genres.slice(0, 10).map(g => (
            onFilterTag ? (
              <button key={g} type="button" onClick={() => onFilterTag({ kind: "genre", value: g })}
                className="rounded-full px-2 py-0.5 text-[11.5px] text-muted hairline transition-colors hover:border-[var(--accent)] hover:text-accent-text">
                {g}
              </button>
            ) : (
              <span key={g} className="rounded-full px-2 py-0.5 text-[11.5px] text-muted hairline">{g}</span>
            )
          ))}
        </div>
      )}
      {displayItem.plot && (
        <div className="mt-3 rounded-[10px] bg-surface/60 px-3 py-2 text-[12.5px] leading-relaxed text-muted hairline">
          <p className={plotExpanded ? "" : "line-clamp-2"}>{displayItem.plot}</p>
          {displayItem.plot.length > 90 && (
            <button type="button" onClick={() => setPlotExpanded(v => !v)}
              className="mt-1 text-[11.5px] text-accent-text hover:underline">
              {plotExpanded ? "收起简介" : "展开简介"}
            </button>
          )}
        </div>
      )}

      <MovieActions item={item} />
      {/* Timestamp Bookmarks */}
      <div className="mt-4 border-t border-line pt-4">
        <p className="flex items-center gap-1.5 text-[12.5px] font-medium text-muted">
          <BookmarkSimpleIcon size={14} />跳转与书签
        </p>
        {bookmarks.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {bookmarks.map((bm, idx) => (
              <span key={`${bm.at}-${idx}`} className="inline-flex items-center gap-1 rounded-full bg-accent-soft pl-2.5 pr-1 py-0.5 text-[12px] text-accent-text tabular">
                <button type="button" disabled={opening} onClick={() => playAt(bm.at)} className="min-h-9 break-all hover:underline">
                  {formatClock(bm.at)}{bm.label && bm.label !== formatClock(bm.at) ? ` ${bm.label}` : ""}
                </button>
                <button type="button" disabled={savingBookmark} onClick={() => void removeBookmark(idx)} aria-label="删除书签" className="rounded-full p-2 hover:bg-black/15">
                  <XIcon size={11} />
                </button>
              </span>
            ))}
          </div>
        )}
        <form className="mt-2 grid grid-cols-[minmax(0,1fr)_auto] gap-2 sm:grid-cols-[1fr_auto_1fr_auto]" onFocus={e => e.currentTarget.scrollIntoView({ block: "nearest" })} onSubmit={event => { event.preventDefault(); void addBookmark(); }}>
          <input aria-label="书签时间" className="field h-10 min-w-0 tabular" value={bmTime} disabled={savingBookmark} aria-invalid={!!timeError} onChange={e => { setBmTime(e.target.value); setTimeError(""); }} placeholder="分:秒 或 时:分:秒" />
          <button type="button" disabled={opening} className="btn btn-line h-10" onClick={() => { const at = readTime(); if (at !== null) playAt(at); }}>
            <PlayIcon size={14} />跳转
          </button>
          <input aria-label="书签备注" className="field h-10 min-w-0" value={bmLabel} disabled={savingBookmark} onChange={e => setBmLabel(e.target.value)} placeholder="备注（可选）" />
          <button type="submit" disabled={savingBookmark} className="btn btn-line h-10">
            <PlusIcon size={14} />添加书签
          </button>
        </form>
        {timeError && <p role="alert" className="mt-2 text-sm text-danger">{timeError}</p>}
      </div>

      {/* Quick Action Bar: Find Actor Other Works + Upgrade Magnet + Trailer + Reviews + Subtitles + External Player */}
      <div className="mt-4 flex flex-wrap gap-2 sm:gap-1.5">
        {displayItem.actors && displayItem.actors.length > 0 && onFindActor && (
          <button type="button" className="btn btn-primary h-8 px-3 sm:px-2 text-[12.5px]" onClick={() => onFindActor(displayItem.actors![0])}>
            <MagnifyingGlassIcon size={14} />找「{displayItem.actors[0]}」的作品
          </button>
        )}
        {displayItem.code && onSearchCode && (
          <button type="button" className="btn btn-line h-8 px-3 sm:px-2 text-[12.5px]" onClick={() => onSearchCode(displayItem.code)}>
            <MagnetIcon size={14} />搜洗版资源
          </button>
        )}
        {displayItem.trailer_url && (
          <button type="button" className={`btn h-8 px-3 sm:px-2 text-[12.5px] ${trailerOpen ? "btn-primary" : "btn-line"}`} onClick={() => setTrailerOpen(v => !v)}>
            <FilmSlateIcon size={14} />{trailerOpen ? "收起预告片" : "预告片"}
          </button>
        )}
        {(displayItem.code || displayItem.javdb_id) && (
          <button type="button" className={`btn h-8 px-3 sm:px-2 text-[12.5px] ${reviewsOpen ? "btn-primary" : "btn-line"}`} onClick={() => setReviewsOpen(v => !v)}>
            <ChatCenteredTextIcon size={14} />短评与片单
          </button>
        )}
        {displayItem.code && (
          <button type="button" className="btn btn-line h-8 px-3 sm:px-2 text-[12.5px]" onClick={() => void searchSubs()} disabled={subLoading}>
            <SubtitlesIcon size={14} />{subLoading ? "搜字幕中…" : "搜中文字幕"}
          </button>
        )}
        <button type="button" className="btn btn-line h-8 px-3 sm:px-2 text-[12.5px]" onClick={() => void toggleMpv()} disabled={mpvLoading}>
          <LinkIcon size={14} />{mpvLoading ? "生成中…" : "外部播放"}
        </button>
      </div>

      {/* Official Preview Trailer Player */}
      {trailerOpen && displayItem.trailer_url && (
        <div className="mt-3 overflow-hidden rounded-[12px] bg-black hairline">
          <video src={displayItem.trailer_url} controls autoPlay playsInline preload="metadata" className="aspect-video w-full" />
        </div>
      )}

      {/* Community Reviews & Related Curated Playlists */}
      {reviewsOpen && (
        <div className="mt-3 rounded-[12px] p-3 hairline">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[12px] font-medium text-muted">JavDB 高赞短评与精选片单</p>
            <button type="button" className="text-[11.5px] text-faint hover:text-ink" onClick={() => setReviewsOpen(false)}>收起</button>
          </div>
          {reviewsQuery.isPending && <div className="mt-2 skeleton h-16 rounded-[8px]" />}
          {reviewsQuery.isError && <ErrorState compact className="mt-2" error={reviewsQuery.error} onRetry={() => reviewsQuery.refetch()} />}
          {!reviewsQuery.isPending && !reviewsQuery.isError && (
            <>
              {(reviewsQuery.data?.related_lists ?? []).length > 0 && (
                <div className="mt-2">
                  <p className="text-[11px] text-faint">收录了这部作品的片单：</p>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {(reviewsQuery.data?.related_lists ?? []).map(lst => (
                      <button key={lst.id} type="button" onClick={() => onOpenPlaylist?.(lst.id)}
                        className="inline-flex items-center gap-1 rounded-full bg-surface px-2.5 py-0.5 text-[11.5px] text-ink hairline transition-colors hover:border-[var(--accent)] hover:text-accent-text">
                        <ListBulletsIcon size={12} />{lst.name}
                        <span className="font-mono text-[10.5px] text-faint tabular">({lst.movies_count})</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {(reviewsQuery.data?.reviews ?? []).length > 0 ? (
                <ul className="mt-2.5 max-h-52 space-y-2 overflow-y-auto pr-0.5">
                  {(reviewsQuery.data?.reviews ?? []).map(rv => (
                    <li key={rv.id} className="rounded-[9px] bg-surface/60 px-2.5 py-2 hairline">
                      <div className="flex items-center justify-between gap-2 text-[11px] text-faint tabular">
                        <span className="font-medium text-muted">{rv.username}</span>
                        <span>{rv.score > 0 ? `${rv.score} 分 · ` : ""}{rv.likes} 赞{rv.created_at ? ` · ${rv.created_at}` : ""}</span>
                      </div>
                      <p className="mt-1 text-[12.5px] leading-relaxed text-ink">{rv.content}</p>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-2 text-[12px] text-faint">暂无高赞短评。</p>
              )}
            </>
          )}
        </div>
      )}

      {/* Official HD Stills Gallery */}
      {(displayItem.samples ?? []).length > 0 && (
        <div className="mt-4 rounded-[12px] p-3 hairline">
          <p className="text-[12px] font-medium text-muted">官方高清剧照（{(displayItem.samples ?? []).length}）</p>
          <div className="mt-2 flex gap-2 overflow-x-auto pb-0.5 [scrollbar-width:none]">
            {(displayItem.samples ?? []).map((imgUrl, idx) => (
              <img key={`${imgUrl}-${idx}`} src={externalCoverSrc(upgradeSampleUrl(imgUrl))} alt="" loading="lazy" referrerPolicy="no-referrer"
                onError={e => { if (e.currentTarget.src !== imgUrl) e.currentTarget.src = imgUrl; }}
                onClick={() => setGallery({ images: allGalleryImgs, index: coverRaw ? idx + 1 : idx })}
                className="h-20 w-32 shrink-0 cursor-pointer rounded-[8px] bg-surface object-cover hairline transition-transform hover:scale-[1.03]" />
            ))}
          </div>
        </div>
      )}

      {/* External Player Launcher */}
      {mpvOpen && mpvData && (
        <div className="mt-3 rounded-[12px] p-3 hairline">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[12px] font-medium text-muted">
              {detectClientOS().label} 外部播放器直连{mpvData.sub_url ? "（已自动附带同目录字幕轨）" : ""}
            </p>
            <button type="button" className="text-[11.5px] text-faint hover:text-ink" onClick={() => setMpvOpen(false)}>收起</button>
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {buildExternalPlayers({
              streamUrl: mpvData.stream_url,
              subUrl: mpvData.sub_url,
              title: item.code || item.title,
              preferred: loadPreferredExternal(),
            }).filter(p => p.kind !== "connector").map(p => (
              <a
                key={p.id}
                href={p.href}
                onClick={() => savePreferredExternal(p.label)}
                className="btn btn-line h-8 px-2.5 text-[12px]"
              >
                {p.label}
              </a>
            ))}
            <button type="button" className="btn btn-ghost h-8 px-2.5 text-[12px]" onClick={() => copyText(mpvData.stream_url, "串流地址")}>
              <CopyIcon size={13} />复制地址
            </button>
            <button type="button" className="btn btn-ghost h-8 px-2.5 text-[12px]" onClick={() => copyText(mpvData.mpv_cmd, "MPV 命令")}>
              <CopyIcon size={13} />复制 MPV 命令
            </button>
          </div>
        </div>
      )}

      {/* 9-frame Storyboard quick jump (auto-loaded, pre-warmed in background) */}
      {showScenes && (sbQuery.isPending || sbQuery.data?.pending || (sbQuery.data?.ready && sbQuery.data.frames.length > 0)) && (
        <div className="mt-4 rounded-[12px] p-3 hairline">
          <p className="flex items-center gap-1.5 text-[12px] font-medium text-muted">
            <FilmStripIcon size={14} />场景预览快跳
          </p>
          {(sbQuery.isPending || sbQuery.data?.pending) && (
            <div className="mt-2 grid grid-cols-3 gap-1.5">
              {Array.from({ length: 9 }, (_, i) => <div key={i} className="skeleton aspect-[16/10] rounded-[8px]" />)}
            </div>
          )}
          {sbQuery.data?.ready && sbQuery.data.frames.length > 0 && (
            <div className="mt-2 grid grid-cols-3 gap-1.5">
              {sbQuery.data.frames.map(f => (
                <button key={f.idx} type="button" onClick={() => playAt(f.at)}
                  className="group relative aspect-[16/10] overflow-hidden rounded-[8px] bg-surface">
                  <img src={adultImageSrc(f.url)} alt="" loading="lazy" className="size-full object-cover transition-transform group-hover:scale-105" />
                  <span className="absolute bottom-1 right-1 rounded bg-black/70 px-1 py-px font-mono text-[10px] text-white tabular">
                    {formatClock(f.at)}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* External Chinese Subtitles (Xunlei + SubtitleCat) */}
      {subOpen && (
        <div className="mt-3 rounded-[12px] p-3 hairline">
          <p className="text-[12px] font-medium text-muted">外挂中文字幕（迅雷 · SubtitleCat）</p>
          {subLoading && <div className="mt-2 skeleton h-12 rounded-[8px]" />}
          {!subLoading && subHits && subHits.length === 0 && (
            <p className="mt-2 text-[12px] text-faint">没有找到「{item.code}」的公开中文字幕。</p>
          )}
          {!subLoading && subHits && subHits.length > 0 && (
            <ul className="mt-2 space-y-2">
              {subHits.slice(0, 8).map(h => (
                <li key={h.url} className="rounded-[10px] p-2 hairline">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[12.5px] font-medium text-ink">{h.title}</p>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-faint">
                        {h.provider && <span className="rounded bg-surface px-1.5 py-px hairline text-muted">{h.provider}</span>}
                        {h.format && <span className="font-mono uppercase">{h.format}</span>}
                        <span>{h.lang}</span>
                        {h.downloads ? <span>· {h.downloads}</span> : null}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button type="button" onClick={() => void toggleSubPreview(h)}
                        className="btn btn-ghost h-7 px-2 text-[11.5px] text-muted hover:text-ink">
                        <EyeIcon size={13} />{previewUrl === h.url ? "收起" : "预览"}
                      </button>
                      <button type="button" disabled={savingSub === h.url} onClick={() => void saveSub(h)}
                        className="btn btn-line h-7 shrink-0 px-2.5 text-[11.5px]">
                        {savingSub === h.url ? "保存中…" : "保存字幕"}
                      </button>
                    </div>
                  </div>
                  {previewUrl === h.url && (
                    <div className="mt-2 rounded-[8px] bg-surface/70 p-2.5 text-[11.5px] hairline">
                      {previewLoading && <div className="skeleton h-14 rounded-[6px]" />}
                      {!previewLoading && previewData && (
                        <>
                          <div className="flex flex-wrap items-center justify-between gap-2 text-faint tabular">
                            <span>共 {previewData.cues} 句台词 · 结束于 {formatClock(previewData.end)}</span>
                            {previewData.mismatch_warn && <span className="text-amber-500">{previewData.mismatch_warn}</span>}
                          </div>
                          {previewData.lines.length > 0 ? (
                            <ul className="mt-1.5 max-h-36 space-y-1 overflow-y-auto text-muted">
                              {previewData.lines.map((ln, idx) => (
                                <li key={idx} className="flex gap-2 leading-snug">
                                  <span className="shrink-0 font-mono text-[10.5px] text-faint tabular">{formatClock(ln.start)}</span>
                                  <span className="min-w-0 flex-1 break-words text-ink">{ln.text}</span>
                                </li>
                              ))}
                            </ul>
                          ) : (
                            <p className="mt-1 text-faint">未能解析出文本台词行。</p>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* Related movies (alias-aware actor / series / studio / genre weighted) */}
      {related.length > 0 && (
        <div className="mt-4 border-t border-line pt-4">
          <p className="text-[12.5px] font-medium text-muted">同主演 / 同系列相关藏片</p>
          <div className="mt-2 flex gap-2.5 overflow-x-auto pb-1 [scrollbar-width:none]">
            {related.map(({ it: rel, reason }) => {
              const rImg = adultImageSrc(rel.cover || rel.thumb);
              return (
                <button key={rel.key} type="button" onClick={() => onSelectRelated(rel)}
                  className="w-[136px] shrink-0 text-left group">
                  <div className="relative aspect-[16/10] overflow-hidden rounded-[8px] bg-surface hairline">
                    {rImg && <img src={rImg} alt="" loading="lazy" className="size-full object-cover transition-transform group-hover:scale-105" />}
                    {rel.code && <span className="absolute left-1 top-1 rounded bg-black/70 px-1 py-px font-mono text-[10px] text-white">{rel.code}</span>}
                    {reason && <span className="absolute bottom-1 right-1 rounded bg-black/70 px-1 py-px text-[9.5px] text-white/90">{reason}</span>}
                  </div>
                  <p className="mt-1 truncate text-[11.5px] text-muted group-hover:text-ink">{rel.title || rel.name}</p>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Manual re-scrape */}
      <div className="mt-4 border-t border-line pt-4">
        <p className="text-[12.5px] font-medium text-muted">手动按番号重新刮削</p>
        <div className="mt-2 flex gap-2">
          <input className="field h-9 font-mono text-[13px]" value={scrapeQ} onChange={e => setScrapeQ(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter") void runSearch(); }} placeholder="输入番号如 ABW-194" />
          <button type="button" className="btn btn-line h-9 shrink-0 px-3 text-[13px]" disabled={searching} onClick={() => void runSearch()}>
            {searching ? "查询中…" : "查询"}
          </button>
        </div>
        {results && results.length > 0 && (
          <ul className="mt-2.5 space-y-1.5">
            {results.map((m, idx) => (
              <li key={`${m.code}-${idx}`} className="flex items-center justify-between gap-2 rounded-[10px] p-2 hairline">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] font-medium text-ink">{m.code} {m.title}</p>
                  <p className="truncate text-[11.5px] text-faint">
                    {(m.actors ?? []).join("、")} {m.date} · {m.source}
                  </p>
                </div>
                <button type="button" className="btn btn-primary h-8 shrink-0 px-3 text-[12px]" disabled={binding} onClick={() => void bindMeta(m)}>
                  选用
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <AdultLightbox gallery={gallery} setGallery={setGallery} />
    </Sheet>
  );
}

export function AdultActorWorksSheet({ actor, onClose, onSearchCode }: {
  actor: string; onClose: () => void; onSearchCode: (code: string) => void;
}) {
  const client = useQueryClient();
  const [page, setPage] = useState(1);
  const [allItems, setAllItems] = useState<AdultDiscoverItem[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [gallery, setGallery] = useState<{ images: string[]; index: number } | null>(null);
  const [following, setFollowing] = useState(false);
  const [wished, setWished] = useState<Set<string>>(new Set());

  const profileQuery = useQuery({
    queryKey: ["adult-actor-profile", actor],
    queryFn: () => adult.actorProfile(actor),
    staleTime: 30 * 60_000,
    retry: false,
  });
  const profile = profileQuery.data?.profile;

  const query = useQuery({
    queryKey: ["adult-actor-works", actor, page],
    queryFn: () => adult.actorWorks(actor, page),
    staleTime: 10 * 60_000,
    retry: false,
  });

  useEffect(() => {
    setPage(1);
    setAllItems([]);
    setHasMore(false);
  }, [actor]);

  useEffect(() => {
    if (!query.data) return;
    setHasMore(query.data.has_more);
    setAllItems(prev => {
      const base = page === 1 ? [] : prev;
      const seen = new Set(base.map(i => i.code));
      const next = [...base];
      for (const it of query.data.items ?? []) {
        if (!seen.has(it.code)) {
          seen.add(it.code);
          next.push(it);
        }
      }
      return next;
    });
  }, [query.data, page]);

  const followActor = async (): Promise<void> => {
    setFollowing(true);
    try {
      await adult.followAction(actor, "add");
      void client.invalidateQueries({ queryKey: ["adult-follows"] });
      toast.success("已订阅演员追更", actor);
    } catch (e) {
      toast.error("订阅失败", e);
    } finally { setFollowing(false); }
  };

  return (
    <Sheet open onClose={onClose} width={700} title={`主演作品 · ${actor}`}
      footer={
        <>
          <button type="button" className="btn btn-line" disabled={following} onClick={() => void followActor()}>
            <UserPlusIcon size={15} />订阅追更
          </button>
          <button type="button" className="btn btn-primary ml-auto" onClick={() => { onClose(); onSearchCode(actor); }}>
            <MagnifyingGlassIcon size={15} />全网直搜「{actor}」
          </button>
        </>
      }>
      {profile && (
        <div className="mb-4 flex items-center gap-3.5 rounded-[12px] bg-surface/60 p-3 hairline">
          <div className="relative size-16 shrink-0 overflow-hidden rounded-[12px] bg-bg hairline">
            <img src={adultActorAvatarSrc(profile.name || actor)} alt=""
              onError={e => { e.currentTarget.style.display = "none"; }}
              className="size-full object-cover object-top" />
            <span className="pointer-events-none absolute inset-0 -z-10 grid place-items-center text-faint">
              <UserIcon size={24} />
            </span>
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[14.5px] font-semibold text-ink">{profile.name || actor}</p>
            {profile.aliases && profile.aliases.length > 0 && (
              <p className="mt-0.5 truncate text-[12px] text-muted">曾用名：{profile.aliases.join(" / ")}</p>
            )}
            {(profile.birthday || profile.height || profile.cup || profile.measurements || profile.debut) && (
              <p className="mt-1 flex flex-wrap gap-x-2.5 gap-y-0.5 text-[11.5px] text-faint tabular">
                {profile.birthday && <span>{profile.birthday}</span>}
                {profile.height && <span>{profile.height}</span>}
                {profile.cup && <span>{profile.cup}</span>}
                {profile.measurements && <span>{profile.measurements}</span>}
                {profile.debut && <span>{profile.debut} 出道</span>}
              </p>
            )}
          </div>
        </div>
      )}
      {query.isPending && page === 1 && (
        <div className="space-y-3">
          {Array.from({ length: 3 }, (_, i) => <div key={i} className="skeleton h-32 rounded-[12px]" />)}
        </div>
      )}
      {query.isError && <ErrorState compact error={query.error} onRetry={() => query.refetch()} />}
      {!query.isPending && !query.isError && allItems.length === 0 && (
        <div className="py-10 text-center">
          <p className="text-[13.5px] text-muted">暂未检索到「{actor}」的公开作品列表</p>
          <button type="button" className="btn btn-primary mt-3 h-9 px-4 text-[13px]" onClick={() => { onClose(); onSearchCode(actor); }}>
            直接用私密找资源搜索「{actor}」
          </button>
        </div>
      )}
      {allItems.length > 0 && (
        <div className="max-h-[60dvh] space-y-3 overflow-y-auto pr-0.5">
          {allItems.map(rec => {
            const allImgs = [rec.cover_url, ...(rec.samples ?? [])].filter(Boolean);
            const isWished = wished.has(rec.code);
            return (
              <div key={rec.code} className="rounded-[12px] p-3 hairline">
                <div className="flex items-start gap-3">
                  <img src={externalCoverSrc(rec.cover_url)} alt="" loading="lazy" referrerPolicy="no-referrer"
                    onError={e => { if (rec.cover_url && e.currentTarget.src !== rec.cover_url) e.currentTarget.src = rec.cover_url; }}
                    onClick={() => setGallery({ images: allImgs, index: 0 })}
                    className="aspect-[16/10] w-[112px] shrink-0 cursor-pointer rounded-[8px] object-cover bg-surface hairline sm:w-[132px]" />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <span className="rounded-[6px] bg-accent px-1.5 py-px font-mono text-[11.5px] font-semibold text-accent-ink">{rec.code}</span>
                        {rec.rating ? <span className="font-mono text-[11.5px] text-muted tabular">{rec.rating.toFixed(1)} 分</span> : null}
                        {rec.in_library && (
                          <span className="rounded-[6px] bg-accent-soft px-1.5 py-px text-[10.5px] font-medium text-accent-text">库内已有</span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5">
                        {!rec.in_library && (
                          <button type="button" disabled={isWished}
                            onClick={() => {
                              setWished(s => new Set(s).add(rec.code));
                              void adult.wishlistAction({ action: "add", code: rec.code, rule: "cnsub", auto_offline: true, title: rec.title, cover_url: rec.cover_url, actors: [actor] })
                                .then(() => { void client.invalidateQueries({ queryKey: ["adult-wishlist"] }); toast.success("已加入心愿单", `${rec.code} · 等中字自动离线`); })
                                .catch(e => { setWished(s => { const n = new Set(s); n.delete(rec.code); return n; }); toast.error("添加失败", e); });
                            }}
                            className={`btn h-7 shrink-0 px-2 text-[11.5px] ${isWished ? "btn-line text-accent-text" : "btn-line"}`}>
                            {isWished ? "已蹲守" : "+ 等中字"}
                          </button>
                        )}
                        <button type="button" className="btn btn-primary h-7 shrink-0 px-2.5 text-[11.5px]"
                          onClick={() => { onClose(); onSearchCode(rec.code); }}>
                          搜资源
                        </button>
                      </div>
                    </div>
                    <p className="mt-1 line-clamp-2 text-[13px] font-medium leading-snug text-ink">{rec.title || rec.code}</p>
                    <p className="mt-0.5 truncate text-[11.5px] text-faint tabular">
                      {[rec.date, rec.runtime ? `${rec.runtime}分钟` : "", rec.studio].filter(Boolean).join(" · ")}
                    </p>
                  </div>
                </div>
                {(rec.samples ?? []).length > 0 && (
                  <div className="mt-2.5 flex gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none]">
                    {(rec.samples ?? []).map((imgUrl, idx) => (
                      <img key={idx} src={upgradeSampleUrl(imgUrl)} alt="" loading="lazy" referrerPolicy="no-referrer"
                        onError={e => { if (e.currentTarget.src !== imgUrl) e.currentTarget.src = imgUrl; }}
                        onClick={() => setGallery({ images: allImgs, index: idx + 1 })}
                        className="h-16 w-24 shrink-0 cursor-pointer rounded-[7px] object-cover bg-surface hairline transition-transform hover:scale-[1.03]" />
                    ))}
                  </div>
                )}
              </div>
            );
          })}
          {hasMore && (
            <button type="button" disabled={query.isFetching} onClick={() => setPage(p => p + 1)}
              className="btn btn-line h-9 w-full text-[13px]">
              {query.isFetching ? "加载更多作品中…" : "加载更多作品"}
            </button>
          )}
        </div>
      )}
      <AdultLightbox gallery={gallery} setGallery={setGallery} proxyExternal={false} />
    </Sheet>
  );
}
