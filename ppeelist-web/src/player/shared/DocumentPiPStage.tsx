import {
  ArrowClockwiseIcon,
  ArrowCounterClockwiseIcon,
  ArrowsOutSimpleIcon,
  ChatTextIcon,
  PauseIcon,
  PlayIcon,
  SpeakerHighIcon,
  SpeakerSlashIcon,
  SubtitlesIcon,
  SubtitlesSlashIcon,
} from "@phosphor-icons/react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { formatClock } from "../../lib/progress";

interface DocumentPiPStageProps {
  pipWin: Window | null;
  title: string;
  playing: boolean;
  muted: boolean;
  time: number;
  duration: number;
  danmakuEnabled?: boolean;
  canToggleSub?: boolean;
  subEnabled?: boolean;
  onTogglePlay: () => void;
  onSeekBy: (delta: number) => void;
  onSeekTo: (target: number) => void;
  onToggleMute: () => void;
  onToggleDanmaku?: () => void;
  onToggleSub?: () => void;
  onExit: () => void;
  onControlsChange?: (shown: boolean) => void;
  children: ReactNode;
}

function mirrorHeadStyles(srcDoc: Document, dstDoc: Document): () => void {
  const dstHead = dstDoc.head;
  if (!dstHead) return () => undefined;

  if (!dstHead.querySelector("base")) {
    const base = dstDoc.createElement("base");
    base.href = srcDoc.baseURI;
    dstHead.prepend(base);
  }

  const mirroredNodes = new WeakSet<Node>();
  const mirroredHrefs = new Set<string>(
    [...dstHead.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].map(l => l.href),
  );
  let sheetSeq = 0;

  // Synchronously inline same-origin stylesheets so Tailwind utilities (.size-full,
  // .inset-0, tokens) apply immediately before stageHost mounts in the PiP window.
  for (const sheet of srcDoc.styleSheets) {
    const owner = sheet.ownerNode;
    if (owner && mirroredNodes.has(owner)) continue;
    const ownerId = owner instanceof Element ? owner.id : "";
    if (ownerId && dstDoc.getElementById(ownerId)) {
      if (owner) mirroredNodes.add(owner);
      continue;
    }
    try {
      const rulesText = [...sheet.cssRules].map(r => r.cssText).join("\n");
      const clone = dstDoc.createElement("style");
      clone.id = ownerId || `pip-sheet-${sheetSeq++}`;
      clone.textContent = rulesText;
      if (owner instanceof HTMLStyleElement && owner.media) clone.media = owner.media;
      else if (owner instanceof HTMLLinkElement && owner.media) clone.media = owner.media;
      dstHead.appendChild(clone);
      if (owner) mirroredNodes.add(owner);
    } catch {
      if (sheet.href && !mirroredHrefs.has(sheet.href)) {
        const link = dstDoc.createElement("link");
        link.rel = "stylesheet";
        link.href = sheet.href;
        if (owner instanceof HTMLLinkElement) {
          if (owner.crossOrigin) link.crossOrigin = owner.crossOrigin;
          if (owner.media) link.media = owner.media;
        }
        dstHead.appendChild(link);
        mirroredHrefs.add(sheet.href);
        if (owner) mirroredNodes.add(owner);
      }
    }
  }

  const syncAddedNode = (node: Node) => {
    if (mirroredNodes.has(node)) return;
    if (node instanceof HTMLStyleElement) {
      if (node.id && dstDoc.getElementById(node.id)) return;
      const clone = dstDoc.createElement("style");
      if (node.id) clone.id = node.id;
      clone.textContent = node.textContent;
      if (node.media) clone.media = node.media;
      dstHead.appendChild(clone);
      mirroredNodes.add(node);
    } else if (node instanceof HTMLLinkElement && node.rel === "stylesheet" && node.href) {
      if (mirroredHrefs.has(node.href)) return;
      const clone = dstDoc.createElement("link");
      clone.rel = "stylesheet";
      clone.href = node.href;
      if (node.crossOrigin) clone.crossOrigin = node.crossOrigin;
      if (node.media) clone.media = node.media;
      dstHead.appendChild(clone);
      mirroredHrefs.add(node.href);
      mirroredNodes.add(node);
    }
  };

  const observer = typeof MutationObserver !== "undefined"
    ? new MutationObserver(mutations => {
        for (const mutation of mutations) {
          for (const added of mutation.addedNodes) syncAddedNode(added);
        }
      })
    : null;
  observer?.observe(srcDoc.head, { childList: true });

  return () => observer?.disconnect();
}

/**
 * Stable portal stage that moves live <video>, DanmakuLayer, and SubtitleLayer
 * into a Chromium Document Picture-in-Picture window without unmounting or reloading media.
 */
export function DocumentPiPStage({
  pipWin,
  title,
  playing,
  muted,
  time,
  duration,
  danmakuEnabled,
  canToggleSub,
  subEnabled,
  onTogglePlay,
  onSeekBy,
  onSeekTo,
  onToggleMute,
  onToggleDanmaku,
  onToggleSub,
  onExit,
  onControlsChange,
  children,
}: DocumentPiPStageProps) {
  const slotRef = useRef<HTMLDivElement>(null);
  const stageHost = useMemo(() => {
    const el = document.createElement("div");
    el.setAttribute("data-pip-stage", "");
    el.style.cssText = "position:absolute;inset:0;overflow:hidden;background:#060607;";
    return el;
  }, []);

  const [hovered, setHovered] = useState(false);
  const [introReveal, setIntroReveal] = useState(false);
  const active = !!pipWin && !pipWin.closed;
  const showControls = active && (hovered || !playing || introReveal);

  const callbacksRef = useRef({ onTogglePlay, onSeekBy, onToggleMute, onExit });
  callbacksRef.current = { onTogglePlay, onSeekBy, onToggleMute, onExit };

  useEffect(() => {
    onControlsChange?.(showControls);
  }, [showControls, onControlsChange]);

  useEffect(() => {
    if (!active) return;
    setIntroReveal(true);
    const timer = window.setTimeout(() => setIntroReveal(false), 1800);
    return () => window.clearTimeout(timer);
  }, [active]);

  useLayoutEffect(() => {
    if (!pipWin || pipWin.closed) {
      stageHost.style.containerType = "normal";
      stageHost.style.pointerEvents = "none";
      if (slotRef.current && stageHost.parentNode !== slotRef.current) {
        slotRef.current.appendChild(stageHost);
      }
      return;
    }

    const dstDoc = pipWin.document;
    dstDoc.documentElement.className = document.documentElement.className;
    if (document.documentElement.dataset.theme) {
      dstDoc.documentElement.dataset.theme = document.documentElement.dataset.theme;
    }
    if (document.documentElement.dataset.motion) {
      dstDoc.documentElement.dataset.motion = document.documentElement.dataset.motion;
    }
    dstDoc.title = title || "画中画播放";
    dstDoc.documentElement.style.cssText = "margin:0;padding:0;width:100%;height:100%;background:#060607;overflow:hidden;";
    dstDoc.body.style.cssText = "margin:0;padding:0;width:100%;height:100%;position:relative;background:#060607;color:#fff;overflow:hidden;user-select:none;";

    const stopMirror = mirrorHeadStyles(document, dstDoc);
    stageHost.style.width = "100%";
    stageHost.style.height = "100%";
    stageHost.style.containerType = "size";
    stageHost.style.pointerEvents = "auto";
    dstDoc.body.appendChild(stageHost);

    let idleTimer = 0;
    const wakeControls = () => {
      setHovered(true);
      window.clearTimeout(idleTimer);
      idleTimer = window.setTimeout(() => setHovered(false), 2400);
    };
    const onLeave = () => {
      window.clearTimeout(idleTimer);
      setHovered(false);
    };
    const onStageClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest("button, [role='slider']")) return;
      wakeControls();
      callbacksRef.current.onTogglePlay();
    };
    const onPageHide = () => {
      window.clearTimeout(idleTimer);
      if (slotRef.current && stageHost.parentNode !== slotRef.current) {
        stageHost.style.containerType = "normal";
        stageHost.style.pointerEvents = "none";
        slotRef.current.appendChild(stageHost);
      }
      callbacksRef.current.onExit();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.code === "Space" || e.key === " ") {
        e.preventDefault();
        callbacksRef.current.onTogglePlay();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        callbacksRef.current.onSeekBy(-5);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        callbacksRef.current.onSeekBy(5);
      } else if (e.key === "m" || e.key === "M") {
        e.preventDefault();
        callbacksRef.current.onToggleMute();
      }
    };

    stageHost.addEventListener("mouseenter", wakeControls);
    stageHost.addEventListener("mousemove", wakeControls);
    stageHost.addEventListener("mouseleave", onLeave);
    stageHost.addEventListener("click", onStageClick);
    pipWin.addEventListener("pagehide", onPageHide);
    pipWin.addEventListener("keydown", onKeyDown);

    return () => {
      window.clearTimeout(idleTimer);
      stopMirror();
      stageHost.removeEventListener("mouseenter", wakeControls);
      stageHost.removeEventListener("mousemove", wakeControls);
      stageHost.removeEventListener("mouseleave", onLeave);
      stageHost.removeEventListener("click", onStageClick);
      pipWin.removeEventListener("pagehide", onPageHide);
      pipWin.removeEventListener("keydown", onKeyDown);
      if (slotRef.current && stageHost.parentNode !== slotRef.current) {
        stageHost.style.containerType = "normal";
        stageHost.style.pointerEvents = "none";
        slotRef.current.appendChild(stageHost);
      }
    };
  }, [pipWin, stageHost]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (pipWin && !pipWin.closed) {
      pipWin.document.title = title || "画中画播放";
    }
  }, [pipWin, title]);

  const ratio = duration > 0 ? Math.min(1, Math.max(0, time / duration)) : 0;
  const btnFocus = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70";

  return (
    <>
      <div ref={slotRef} className="pointer-events-none absolute inset-0 overflow-hidden" />

      {active && (
        <div
          data-testid="doc-pip-placeholder"
          className="absolute inset-0 z-[1] flex flex-col items-center justify-center gap-3 bg-stage-deep px-6 text-center text-white"
        >
          <p className="text-[14px] font-medium text-white/90">正在画中画小窗播放</p>
          <p className="max-w-[36ch] truncate text-[12px] text-white/55">{title}</p>
          <button
            type="button"
            onClick={onExit}
            className={`mt-1 inline-flex h-9 items-center gap-1.5 rounded-full bg-white/12 px-4 text-[13px] font-medium text-white transition-colors hover:bg-white/22 ${btnFocus}`}
          >
            <ArrowsOutSimpleIcon size={15} />
            <span>返回当前窗口</span>
          </button>
        </div>
      )}

      {createPortal(
        <>
          {children}
          {active && (
            <>
              <div
                aria-hidden={!showControls}
                className={`pointer-events-none absolute inset-x-0 top-0 z-[10] flex items-center justify-between gap-2 bg-gradient-to-b from-black/82 via-black/40 to-transparent px-3 pb-5 pt-2 transition-opacity duration-200 ${showControls ? "opacity-100" : "opacity-0"}`}
              >
                <p className="min-w-0 flex-1 truncate text-[12px] font-medium text-white/95">{title}</p>
                <button
                  type="button"
                  aria-label="返回页面"
                  title="返回页面"
                  onClick={onExit}
                  className={`pointer-events-auto grid size-7 shrink-0 place-items-center rounded-full bg-white/12 text-white transition-colors hover:bg-white/22 ${btnFocus}`}
                >
                  <ArrowsOutSimpleIcon size={14} />
                </button>
              </div>

              <div
                aria-hidden={!showControls}
                className={`pointer-events-none absolute inset-x-0 bottom-0 z-[10] bg-gradient-to-t from-black/88 via-black/55 to-transparent px-2.5 pb-2 pt-6 transition-opacity duration-200 ${showControls ? "opacity-100" : "opacity-0"}`}
              >
                <div
                  role="slider"
                  aria-label="画中画进度"
                  aria-valuemin={0}
                  aria-valuemax={Math.round(duration)}
                  aria-valuenow={Math.round(time)}
                  tabIndex={0}
                  onClick={e => {
                    if (!duration) return;
                    const rect = e.currentTarget.getBoundingClientRect();
                    const frac = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
                    onSeekTo(frac * duration);
                  }}
                  onKeyDown={e => {
                    if (!duration) return;
                    if (e.key === "ArrowLeft") { e.preventDefault(); onSeekBy(-5); }
                    else if (e.key === "ArrowRight") { e.preventDefault(); onSeekBy(5); }
                    else if (e.key === "Home") { e.preventDefault(); onSeekTo(0); }
                    else if (e.key === "End") { e.preventDefault(); onSeekTo(Math.max(0, duration - 0.2)); }
                  }}
                  className={`pointer-events-auto mb-1.5 flex h-3 cursor-pointer items-center rounded-sm ${btnFocus}`}
                >
                  <div className="relative h-[3px] w-full overflow-hidden rounded-full bg-white/22">
                    <span className="absolute inset-y-0 left-0 bg-accent" style={{ width: `${ratio * 100}%` }} />
                  </div>
                </div>

                <div className="pointer-events-auto flex items-center gap-0.5 text-white">
                  <button
                    type="button"
                    aria-label={playing ? "暂停" : "播放"}
                    onClick={onTogglePlay}
                    className={`grid size-7 shrink-0 place-items-center rounded-full bg-accent text-accent-ink ${btnFocus}`}
                  >
                    {playing ? <PauseIcon size={13} weight="fill" /> : <PlayIcon size={13} weight="fill" className="translate-x-px" />}
                  </button>
                  <button
                    type="button"
                    aria-label="后退 10 秒"
                    onClick={() => onSeekBy(-10)}
                    className={`grid size-7 place-items-center rounded-full text-white/85 transition-colors hover:bg-white/15 ${btnFocus}`}
                  >
                    <ArrowCounterClockwiseIcon size={14} />
                  </button>
                  <button
                    type="button"
                    aria-label="前进 10 秒"
                    onClick={() => onSeekBy(10)}
                    className={`grid size-7 place-items-center rounded-full text-white/85 transition-colors hover:bg-white/15 ${btnFocus}`}
                  >
                    <ArrowClockwiseIcon size={14} />
                  </button>
                  <span className="ml-1 font-mono text-[11px] text-white/80 tabular">
                    {formatClock(time)}{duration > 0 ? ` / ${formatClock(duration)}` : ""}
                  </span>
                  <span className="flex-1" />
                  {danmakuEnabled !== undefined && onToggleDanmaku && (
                    <button
                      type="button"
                      aria-label={danmakuEnabled ? "关闭弹幕" : "开启弹幕"}
                      title={danmakuEnabled ? "关闭弹幕" : "开启弹幕"}
                      aria-pressed={danmakuEnabled}
                      onClick={onToggleDanmaku}
                      className={`grid size-7 place-items-center rounded-full transition-colors hover:bg-white/15 ${danmakuEnabled ? "text-accent" : "text-white/65"} ${btnFocus}`}
                    >
                      <ChatTextIcon size={14} weight={danmakuEnabled ? "fill" : "regular"} />
                    </button>
                  )}
                  {canToggleSub && onToggleSub && (
                    <button
                      type="button"
                      aria-label={subEnabled ? "关闭字幕" : "开启字幕"}
                      title={subEnabled ? "关闭字幕" : "开启字幕"}
                      aria-pressed={!!subEnabled}
                      onClick={onToggleSub}
                      className={`grid size-7 place-items-center rounded-full transition-colors hover:bg-white/15 ${subEnabled ? "text-accent" : "text-white/65"} ${btnFocus}`}
                    >
                      {subEnabled ? <SubtitlesIcon size={14} weight="fill" /> : <SubtitlesSlashIcon size={14} />}
                    </button>
                  )}
                  <button
                    type="button"
                    aria-label={muted ? "取消静音" : "静音"}
                    onClick={onToggleMute}
                    className={`grid size-7 place-items-center rounded-full text-white/85 transition-colors hover:bg-white/15 ${btnFocus}`}
                  >
                    {muted ? <SpeakerSlashIcon size={14} /> : <SpeakerHighIcon size={14} />}
                  </button>
                </div>
              </div>
            </>
          )}
        </>,
        stageHost,
      )}
    </>
  );
}
