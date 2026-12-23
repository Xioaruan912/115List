import { useEffect, useRef, useState } from "react";
import { getCachedHls } from "../lib/hlsPrewarm";

// A separate muted decoder keeps seeking independent from the playing element.
export function ShortPreview({ src, hls, time, inline = false }: { inline?: boolean; src: string; hls: boolean; time: number }) {
  const video = useRef<HTMLVideoElement>(null);
  const target = useRef(time);
  target.current = time;
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const v = video.current;
    if (!v || !src) return;
    let destroy: (() => void) | undefined;
    const timer = window.setTimeout(() => {
      const nativeHls = v.canPlayType("application/vnd.apple.mpegurl") !== "" && /Apple/.test(navigator.vendor);
      if (hls && !nativeHls) {
        const Hls = getCachedHls();
        if (!Hls?.isSupported()) return;
        const decoder = new Hls({ startPosition: target.current, maxBufferLength: 1, maxMaxBufferLength: 3, backBufferLength: 0 });
        destroy = () => decoder.destroy();
        decoder.loadSource(src);
        decoder.attachMedia(v);
      } else {
        v.src = src;
        v.load();
      }
    }, 120);
    return () => {
      clearTimeout(timer);
      destroy?.();
      v.removeAttribute("src");
      v.load();
    };
  }, [src, hls]);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const v = video.current;
      if (v && v.readyState >= 1) v.currentTime = time;
    }, 90);
    return () => clearTimeout(timer);
  }, [time]);
  return <video ref={video} muted playsInline preload="metadata" aria-hidden disablePictureInPicture
    className={`${inline ? "mb-2 h-24 w-full" : "absolute bottom-full left-1/2 mb-2 h-24 w-40 -translate-x-1/2"} rounded-xl bg-black object-contain shadow-lg ${ready ? "" : "opacity-0"}`}
    onLoadedMetadata={e => { e.currentTarget.currentTime = target.current; }}
    onSeeked={e => setReady(Math.abs(e.currentTarget.currentTime - target.current) < 1)}
    onError={() => setReady(false)} />;
}
