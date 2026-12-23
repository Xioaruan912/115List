import { useRef, useEffect, type Dispatch, type SetStateAction } from "react";
import { videoStoryboard, type CloudVideo, type VideoStoryboard } from "../api/fs";
import { preloadLevel } from "../lib/playbackHealth";
import type { PreviewFrame } from "../lib/playerPrefs";

export function useScrubPreview(
  ready: boolean,
  cloudInfo: CloudVideo | null | undefined,
  incognito: boolean,
  url: string,
  duration: number,
  applyVideoStoryboard: (sb: VideoStoryboard, signal: AbortSignal) => Promise<boolean>,
  preloadAndPinSprite: (url: string, signal?: AbortSignal) => Promise<void>,
  setActiveSpriteUrl: (url: string) => void,
  setPreviewFrames: Dispatch<SetStateAction<PreviewFrame[]>>,
) {
  const completed = useRef("");
  const completeTicket = useRef("");
  const blobs = useRef(new Set<string>());
  // Cloud HLS storyboard loader: immediately consume from cloudInfo or poll with fast backoff
  // so Stage 1 (12 anchors) and Stage 2 (36 frames) are pre-decoded before the user scrubs.
  useEffect(() => {
    if (!cloudInfo?.ticket || incognito || (!ready && !cloudInfo.storyboard?.ready)) return;
    const ctrl = new AbortController();
    const run = async () => {
      if (completeTicket.current === cloudInfo.ticket) return;
      let currentPartial = false;
      if (cloudInfo.storyboard?.ready) {
        await applyVideoStoryboard(cloudInfo.storyboard, ctrl.signal);
        currentPartial = !!cloudInfo.storyboard.partial;
        if (!cloudInfo.storyboard.pending && !currentPartial && !ctrl.signal.aborted)
          completeTicket.current = cloudInfo.ticket!;
        if (!ready || (!cloudInfo.storyboard.pending && !currentPartial)) return;
      }
      const delays = [450, 800, 1200, 1800, 2600, 3500, 4500, 5000, 6000, 7000];
      for (const waitMs of delays) {
        if (ctrl.signal.aborted) return;
        await new Promise<void>((r) => {
          const t = window.setTimeout(r, waitMs);
          ctrl.signal.addEventListener(
            "abort",
            () => {
              clearTimeout(t);
              r();
            },
            { once: true },
          );
        });
        if (ctrl.signal.aborted) return;
        try {
          const sb = await videoStoryboard(cloudInfo.ticket!, ctrl.signal);
          if (ctrl.signal.aborted) return;
          if (sb.ready) {
            await applyVideoStoryboard(sb, ctrl.signal);
            currentPartial = !!sb.partial;
            if (!sb.pending && !currentPartial) {
              completeTicket.current = cloudInfo.ticket!;
              return;
            }
          } else if (!sb.pending) {
            return;
          }
        } catch {
          if (ctrl.signal.aborted) return;
        }
      }
    };
    void run();
    return () => ctrl.abort();
  }, [cloudInfo, incognito, ready, applyVideoStoryboard]);

  // Direct/origin video offscreen sprite pre-generator (when no cloud HLS storyboard exists).
  useEffect(() => {
    if (
      !ready ||
      completed.current === url ||
      cloudInfo !== null ||
      incognito ||
      !url ||
      !Number.isFinite(duration) ||
      duration <= 1
    )
      return;
    if (typeof document === "undefined") return;
    let cancelled = false;
    let objectUrl = "";
    const sampler = document.createElement("video");
    sampler.muted = true;
    sampler.playsInline = true;
    sampler.preload = "auto";
    sampler.crossOrigin = "anonymous";

    const cleanupSampler = () => {
      sampler.removeAttribute("src");
      try {
        sampler.load();
      } catch {
        /* ignore */
      }
    };

    const generate = async () => {
      const maxCount = preloadLevel() === "light" ? 6 : 8;
      const count = Math.min(maxCount, Math.max(4, Math.ceil(duration)));
      const cols = Math.min(4, count);
      const rows = Math.ceil(count / cols);
      const tileW = 240;
      const tileH = 135;
      const canvas = document.createElement("canvas");
      canvas.width = cols * tileW;
      canvas.height = rows * tileH;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      await new Promise<void>((resolve) => {
        const done = () => resolve();
        sampler.addEventListener("loadeddata", done, { once: true });
        sampler.addEventListener("error", done, { once: true });
        window.setTimeout(done, 4000);
        sampler.src = url;
        try {
          sampler.load();
        } catch {
          resolve();
        }
      });
      if (cancelled || !sampler.videoWidth || !sampler.videoHeight) {
        cleanupSampler();
        return;
      }

      const tiles: PreviewFrame[] = [];
      for (let i = 0; i < count; i++) {
        if (cancelled) {
          cleanupSampler();
          return;
        }
        const frac = count === 1 ? 0.2 : 0.04 + (0.91 * i) / (count - 1);
        const at = Math.max(0.05, Math.min(duration - 0.1, duration * frac));
        await new Promise<void>((resolve) => {
          const timer = window.setTimeout(resolve, 1200);
          const onSeeked = () => {
            clearTimeout(timer);
            resolve();
          };
          sampler.addEventListener("seeked", onSeeked, { once: true });
          try {
            sampler.currentTime = at;
          } catch {
            clearTimeout(timer);
            resolve();
          }
        });
        if (cancelled) {
          cleanupSampler();
          return;
        }
        const col = i % cols;
        const row = Math.floor(i / cols);
        try {
          ctx.drawImage(sampler, col * tileW, row * tileH, tileW, tileH);
          tiles.push({ at, url: "", sprite: { cols, rows, col, row, tileW, tileH } });
        } catch {
          cleanupSampler();
          return;
        }
      }
      cleanupSampler();
      if (cancelled || !tiles.length) return;

      let spriteUrl = "";
      try {
        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.76));
        if (cancelled) return;
        if (blob && typeof URL.createObjectURL === "function") {
          objectUrl = URL.createObjectURL(blob);
          spriteUrl = objectUrl;
        } else {
          spriteUrl = canvas.toDataURL("image/jpeg", 0.76);
        }
      } catch {
        return;
      }
      if (cancelled || !spriteUrl) return;
      await preloadAndPinSprite(spriteUrl);
      if (cancelled) return;
      completed.current = url;
      setActiveSpriteUrl(spriteUrl);
      setPreviewFrames(tiles.map((t) => ({ ...t, url: spriteUrl })));
    };
    const start = window.setTimeout(() => void generate(), 450);
    return () => {
      clearTimeout(start);
      cancelled = true;
      cleanupSampler();
      if (objectUrl) blobs.current.add(objectUrl);
    };
  }, [ready, cloudInfo, incognito, url, duration, preloadAndPinSprite]);

  useEffect(() => {
    const urls = blobs.current;
    return () => {
      for (const url of urls) URL.revokeObjectURL(url);
    };
  }, []);
}
