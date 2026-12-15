import { CaretDownIcon, PulseIcon } from "@phosphor-icons/react";
import { useLayoutEffect, useMemo, useState, useEffect, type RefObject } from "react";
import { bufferAhead, PlaybackClock } from "../lib/playbackHealth";

type Video = RefObject<HTMLVideoElement | null>;
export function usePlaybackClock(video: Video, identity: string) {
  const clock = useMemo(() => new PlaybackClock(), [identity]);
  useLayoutEffect(() => {
    const v = video.current;
    if (!v) return;
    let frameId: number | undefined;
    const mark = () => { if (!document.hidden) clock.frame(); };
    const arm = () => {
      if (clock.firstFrame !== null) return;
      if (v.readyState >= 2) { mark(); return; }
      if (v.requestVideoFrameCallback) {
        if (frameId === undefined) frameId = v.requestVideoFrameCallback(() => { frameId = undefined; mark(); });
      }
    };
    const playing = () => { clock.endWait(); arm(); };
    arm();
    v.addEventListener("loadeddata", arm);
    const end = () => clock.endWait();
    const wait = () => {
      if (!document.hidden && !v.seeking && !v.paused && !v.ended) clock.wait();
    };
    v.addEventListener("playing", playing);
    v.addEventListener("waiting", wait);
    const ends = ["pause", "seeking", "ended", "emptied", "error"];
    ends.forEach(name => v.addEventListener(name, end));
    document.addEventListener("visibilitychange", end);
    return () => {
      if (frameId !== undefined) v.cancelVideoFrameCallback?.(frameId);
      v.removeEventListener("loadeddata", arm);
      v.removeEventListener("playing", playing);
      v.removeEventListener("waiting", wait);
      ends.forEach(name => v.removeEventListener(name, end));
      document.removeEventListener("visibilitychange", end);
    };
  }, [clock, video]);
  return clock;
}

function snapshot(v: HTMLVideoElement | null, clock: PlaybackClock) {
  const q = v?.getVideoPlaybackQuality?.();
  const seconds = (ms: number) => (ms / 1000).toFixed(2) + " 秒";
  return {
    "首帧耗时": clock.firstFrame === null ? (v && v.readyState >= 2 ? "未记录" : "等待首帧") : seconds(clock.firstFrame),
    "可播缓冲": v ? bufferAhead(v).toFixed(1) + " 秒" : "暂无",
    "线路失败":clock.failures+" 次",
    "卡顿": clock.stalls + " 次 · " + seconds(clock.waited()),
    "丢帧 / 总帧": q ? q.droppedVideoFrames + " / " + q.totalVideoFrames : "不支持",
    "画面尺寸": v?.videoWidth ? v.videoWidth + " × " + v.videoHeight : "未知",
  };
}

export function PlaybackDiagnostics({ video, clock, quality, bitrate, prepared }: {
  video: Video; clock: PlaybackClock; quality: string; bitrate?: number; prepared?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState(() => snapshot(video.current, clock));
  useEffect(() => {
    if (!open) return;
    const tick = () => setRows(snapshot(video.current, clock));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [open, video, clock]);
  return <div className="border-y border-white/10">
    <button type="button" aria-expanded={open} onClick={() => setOpen(v => !v)}
      className="flex min-h-11 w-full items-center gap-2 rounded-lg px-1 text-[13px] font-medium text-white hover:bg-white/5 focus-visible:outline-accent">
      <PulseIcon size={17} className="text-accent" />播放诊断
      <CaretDownIcon size={14} className={`ml-auto ${open ? "rotate-180" : ""}`} />
    </button>
    {open && <dl className="space-y-2 px-1 pt-2 pb-3 text-[12.5px] tabular">
      {Object.entries({ "当前线路": quality || "连接中", ...rows,
        ...(bitrate && bitrate > 0 ? { "标称码率": (bitrate / 1e6).toFixed(2) + " Mbps" } : {}),
        ...(prepared ? { "启动方式": "预加载接力" } : {}),
      }).map(([key, value]) => <div key={key} className="flex items-baseline justify-between gap-2">
        <dt className="shrink-0 text-white/65">{key}</dt><dd className="text-right">{value}</dd>
      </div>)}
    </dl>}
  </div>;
}
