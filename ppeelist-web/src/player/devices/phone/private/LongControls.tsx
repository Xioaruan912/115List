import { useContext, useEffect, useRef, useState, useMemo } from "react";
import {
  DotsThreeIcon,
  EyeSlashIcon,
  ListBulletsIcon,
  FilmStripIcon,
  SkipBackIcon,
  SpeakerHighIcon,
  SpeakerSlashIcon,
  XIcon,
} from "@phosphor-icons/react";
import { adult, adultImageSrc, type AdultBookmark } from "../../../../api/adult";
import { MovieQueue, PrivateCinema } from "../../../../components/PrivateCinema";
import { PreviewThumb, SceneStrip } from "../../../../components/SceneStrip";
import { type PreviewFrame, nearestPreviewFrame } from "../../../../lib/playerPrefs";
import { formatClock } from "../../../../lib/progress";
import { bufferAhead } from "../../../../lib/playbackHealth";
import type { MediaCore } from "../../../shared/useMediaCore";
import { budget, hidePrivate, type PhoneSession } from "./Session";

export function useLongControls(base: MediaCore, marks: AdultBookmark[], phone?: PhoneSession) {
  const cinema = useContext(PrivateCinema);
  const key = phone ? cinema?.current?.key : undefined;
  const [scenes, setScenes] = useState(false);
  const [more, setMore] = useState(false);
  const resume = useRef(false);
  const [board, setBoard] = useState<{ key: string; frames: PreviewFrame[] } | null>(null);
  const { playing, waiting, time, ref, phase, queueOpen } = base;
  const loop = !!phone && cinema?.phone?.mode === "single" && cinema.autoplay;
  const blocked = !phone || cinema?.incognito || base.hidden || phone.shield;
  const ready = !blocked && playing && !waiting && time > 0 && phase === "ready";
  const cloud = base.previewFrames.length > 0;
  useEffect(() => {
    if (!phone || !ref.current) return;
    ref.current.loop = loop;
  }, [phone, loop, ref, phase, key]);
  useEffect(() => {
    if (!ready || !key || cloud || board?.key === key || budget() === "off") return;
    const ctrl = new AbortController();
    let timer = 0;
    const run = async (attempt: number) => {
      const v = ref.current;
      if (!v || document.hidden || ctrl.signal.aborted || v.paused || budget() === "off") return;
      if (bufferAhead(v) < Math.min(2, v.duration - v.currentTime)) {
        if (attempt < 4) timer = window.setTimeout(() => void run(attempt + 1), 1500);
        return;
      }
      try {
        const sb = await adult.storyboard(key, ctrl.signal);
        if (ctrl.signal.aborted) return;
        if (sb.ready && sb.frames?.length)
          setBoard({ key, frames: sb.frames.map((f) => ({ at: f.at, url: adultImageSrc(f.url) })) });
        else if (sb.pending && attempt < 4) timer = window.setTimeout(() => void run(attempt + 1), 3000);
      } catch {
        /* cloud thumbnails can still arrive */
      }
    };
    timer = window.setTimeout(() => void run(0), 800);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [key, ready, cloud, ref, board?.key]);
  const previewFrames = cloud || !key || board?.key !== key || blocked ? base.previewFrames : board.frames;
  const nearest = nearestPreviewFrame(previewFrames, base.activePreview?.target ?? time);
  useEffect(() => {
    if (!ready || cloud || !nearest || budget() !== "full") return;
    const i = previewFrames.indexOf(nearest);
    const imgs = previewFrames.slice(Math.max(0, i - 1), i + 2).map((f) => {
      const img = new Image();
      img.decoding = "async";
      img.src = f.url;
      return img;
    });
    return () => {
      for (const img of imgs) img.removeAttribute("src");
    };
  }, [ready, cloud, nearest, previewFrames]);
  useEffect(() => {
    if (!phone) return;
    if (!queueOpen && resume.current && !document.hidden && !phone.shield) {
      resume.current = false;
      void ref.current?.play().catch(() => {});
    }
    const cancel = () => {
      resume.current = false;
    };
    document.addEventListener("visibilitychange", cancel);
    return () => document.removeEventListener("visibilitychange", cancel);
  }, [phone, queueOpen, ref]);
  useEffect(() => {
    if (!base.visible) setMore(false);
  }, [base.visible]);
  if (!phone || !cinema) return;
  function open(scene: boolean) {
    resume.current = !!ref.current && !ref.current.paused;
    base.closeAllMenus();
    ref.current?.pause();
    setScenes(scene);
    base.setQueueOpen(true);
  }
  const close = () => base.setQueueOpen(false);
  const seek = (at: number) => {
    base.seekTo(at);
    close();
  };
  const previous = cinema.phone?.previous;
  const button = "grid size-11 shrink-0 place-items-center rounded-full active:bg-white/15";
  const bar = (
    <div
      className={`mb-1 flex items-center justify-between text-white ${phone.get().hand === "left" ? "flex-row-reverse" : ""}`}
    >
      <button className={button} aria-label="隐藏并退出" onClick={hidePrivate}>
        <EyeSlashIcon size={21} />
      </button>
      {previous && (
        <button className={button} aria-label="上一部" disabled={cinema.busy} onClick={() => cinema.play(previous)}>
          <SkipBackIcon size={19} />
        </button>
      )}
      <button
        className={button}
        aria-label={base.muted ? "取消静音" : "静音"}
        onClick={() => base.setVolume({ muted: !base.muted })}
      >
        {base.muted ? <SpeakerSlashIcon size={21} className="text-accent" /> : <SpeakerHighIcon size={21} />}
      </button>
      {!cinema.incognito && (
        <button className={button} aria-label="场景" onClick={() => open(true)}>
          <FilmStripIcon size={21} />
        </button>
      )}
      <button className="flex h-11 items-center gap-1 px-2 text-sm" onClick={() => open(false)}>
        <ListBulletsIcon size={20} />
        {cinema.incognito ? "无痕 · " : ""}队列
      </button>
      <button
        className={button}
        aria-label="更多控制"
        aria-expanded={more}
        onClick={() => {
          base.closeAllMenus();
          setMore(!more);
        }}
      >
        <DotsThreeIcon size={24} />
      </button>
    </div>
  );
  const drawer = queueOpen && (
    <div
      className="absolute inset-0 z-40 flex items-end justify-center bg-black/55"
      onClick={close}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") close();
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label={scenes ? "场景" : "播放队列"}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl rounded-t-3xl bg-[#171719] px-4 pb-[max(1rem,env(safe-area-inset-bottom))] text-white"
      >
        <div className="flex h-14 items-center gap-5">
          {["队列", "场景"].slice(0, cinema.incognito ? 1 : 2).map((title, i) => (
            <button
              key={title}
              className={`h-11 px-2 ${scenes === !!i ? "text-accent" : "text-white/70"}`}
              onClick={() => setScenes(!!i)}
            >
              {title}
            </button>
          ))}
          <button className="ml-auto h-11 text-sm" onClick={cinema.lock}>
            立即上锁
          </button>
          <button autoFocus className={button} aria-label="关闭" onClick={close}>
            <XIcon size={20} />
          </button>
        </div>
        <div className="max-h-[65dvh] overflow-y-auto overscroll-contain">
          {scenes && !cinema.incognito ? (
            <Filmstrip frames={previewFrames} time={time} marks={marks} seek={seek} />
          ) : (
            <MovieQueue playing />
          )}
        </div>
      </section>
    </div>
  );
  return { previewFrames, bar, drawer, more };
}

function Filmstrip({
  frames,
  time,
  marks,
  seek,
}: {
  frames: PreviewFrame[];
  time: number;
  marks: AdultBookmark[];
  seek: (n: number) => void;
}) {
  const [large, setLarge] = useState<PreviewFrame>();
  const timer = useRef(0);
  const didHold = useRef(false);
  const active = useRef<HTMLButtonElement>(null);
  const selected = nearestPreviewFrame(frames, time);
  const index = selected ? frames.indexOf(selected) : 0;
  const [center, setCenter] = useState(index);
  useEffect(() => {
    active.current?.scrollIntoView?.({ block: "nearest", inline: "center" });
    return () => clearTimeout(timer.current);
  }, []);
  const cancel = () => clearTimeout(timer.current);
  const origin = useRef(0);
  const highlights = useMemo(() => frames.slice(Math.max(0, index - 4), index + 5), [frames, index]);
  return (
    <>
      {large && (
        <button className="relative mb-2 block w-full" onClick={() => seek(large.at)}>
          <PreviewThumb className="mx-auto aspect-video max-h-[27dvh] rounded-xl object-cover" frame={large} />
          <span className="absolute inset-x-0 bottom-1">{formatClock(large.at)}</span>
        </button>
      )}
      {frames.length ? (
        <div
          className="flex snap-x gap-2 overflow-x-auto py-2"
          onScroll={(e) => {
            cancel();
            setCenter(Math.round((e.currentTarget.scrollLeft + e.currentTarget.clientWidth / 2) / 120));
          }}
        >
          {frames.map((f, i) => (
            <button
              key={i}
              ref={f === selected ? active : undefined}
              className={`w-28 shrink-0 snap-center select-none text-xs tabular ${f === selected ? "text-accent" : ""}`}
              onContextMenu={(e) => e.preventDefault()}
              onPointerDown={(e) => {
                cancel();
                didHold.current = false;
                origin.current = e.clientX;
                timer.current = window.setTimeout(() => {
                  didHold.current = true;
                  setLarge(f);
                }, 390);
              }}
              onPointerMove={(e) => {
                if (Math.abs(e.clientX - origin.current) > 8) cancel();
              }}
              onPointerUp={cancel}
              onPointerCancel={cancel}
              onClick={() => {
                if (!didHold.current) seek(f.at);
                didHold.current = false;
              }}
            >
              <div className="pointer-events-none mb-1 aspect-video w-28 rounded-lg bg-white/10">
                {Math.abs(i - center) < 4 && (
                  <PreviewThumb className="size-full rounded-lg object-cover" frame={f} />
                )}
              </div>
              {formatClock(f.at)}
            </button>
          ))}
        </div>
      ) : (
        <p className="py-4 text-sm text-white/65">暂时没有场景预览</p>
      )}
      {marks.map((m) => (
        <button key={m.at} className="mr-2 min-h-11 rounded-xl bg-white/10 px-3 text-sm" onClick={() => seek(m.at)}>
          {m.label || "书签"} · {formatClock(m.at)}
        </button>
      ))}
      <SceneStrip frames={highlights} seek={seek} />
    </>
  );
}
