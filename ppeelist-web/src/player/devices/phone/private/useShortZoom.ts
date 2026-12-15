import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { mapRotatedDelta } from "../../../../lib/playerPrefs";

// Only trim symmetric, near-black edges. A dark scene or unreadable frame stays intact.
export function borderTrim(data: Uint8ClampedArray, rows: boolean) {
  const line = (i: number) => {
    let sum = 0;
    for (let j = 0; j < 32; j++) {
      const k = (rows ? i * 32 + j : j * 32 + i) * 4;
      sum += Math.max(data[k], data[k + 1], data[k + 2]);
    }
    return sum / 32;
  };
  let n = 0;
  while (n < 6 && line(n) < 12 && line(31 - n) < 12) n++;
  return n >= 2 && line(n) > 35 && line(31 - n) > 35 ? n : 0;
}
function gap(ts: React.TouchList) {
  return Math.hypot(ts[0].clientX - ts[1].clientX, ts[0].clientY - ts[1].clientY);
}
export function useShortZoom(
  enabled: boolean,
  video: RefObject<HTMLVideoElement | null>,
  id: string,
  rotated: boolean,
  crop: boolean,
  ready: boolean,
) {
  const view = useRef({ scale: 1, x: 0, y: 0, auto: 1 });
  const touch = useRef<{ x: number; y: number; distance: number; start: number } | null>(null);
  const render = () => {
    const v = video.current,
      p = view.current;
    if (!v) return;
    const x = (v.clientWidth * (p.scale - 1)) / 2,
      y = (v.clientHeight * (p.scale - 1)) / 2;
    p.x = Math.min(x, Math.max(-x, p.x));
    p.y = Math.min(y, Math.max(-y, p.y));
    v.style.transform =
      p.scale === 1 && p.auto === 1 ? "" : `translate3d(${p.x}px,${p.y}px,0) scale(${p.scale * p.auto})`;
  };
  const reset = () => {
    touch.current = null;
    view.current = { scale: 1, x: 0, y: 0, auto: 1 };
    render();
  };
  useLayoutEffect(() => {
    if (!enabled) return;
    const v = video.current;
    reset();
    return () => {
      if (v) v.style.transform = "";
    };
  }, [enabled, id, rotated, crop, video]);
  useEffect(() => {
    if (!enabled || !ready || !crop) return;
    const sample = () => {
      const v = video.current;
      if (!v || !v.videoHeight || document.hidden || view.current.scale !== 1) return 1;
      try {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 32;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) return 1;
        ctx.drawImage(v, 0, 0, 32, 32);
        const data = ctx.getImageData(0, 0, 32, 32).data;
        const aspect = v.videoWidth / v.videoHeight,
          screen = v.clientWidth / v.clientHeight;
        const trim = borderTrim(data, aspect < screen);
        return Math.min(1.33, Math.max(aspect / screen, screen / aspect), 16 / (16 - trim));
      } catch {
        return 1;
      }
    };
    let timer = window.setTimeout(() => {
      const a = sample();
      if (a > 1)
        timer = window.setTimeout(() => {
          const b = sample();
          if (b > 1) {
            view.current.auto = Math.min(a, b);
            render();
          }
        }, 400);
    }, 520);
    return () => clearTimeout(timer);
  }, [enabled, id, rotated, ready, crop, video]);
  return {
    zoomed: () => view.current.scale > 1 || view.current.auto > 1,
    reset,
    start(ts: React.TouchList) {
      if (!enabled || !ts.length || (ts.length === 1 && view.current.scale === 1)) return false;
      touch.current = {
        x: ts[0].clientX,
        y: ts[0].clientY,
        distance: ts.length > 1 ? gap(ts) : 0,
        start: view.current.scale,
      };
      return true;
    },
    move(ts: React.TouchList) {
      const st = touch.current;
      if (!enabled || !st || !ts.length) return false;
      if (ts.length > 1 && st.distance) {
        view.current.scale = Math.max(1, Math.min(3, (st.start * gap(ts)) / st.distance));
      } else if (!st.distance) {
        const d = mapRotatedDelta(ts[0].clientX - st.x, ts[0].clientY - st.y, rotated);
        view.current.x += d.x;
        view.current.y += d.y;
        st.x = ts[0].clientX;
        st.y = ts[0].clientY;
      }
      render();
      return true;
    },
    end() {
      touch.current = null;
    },
  };
}
