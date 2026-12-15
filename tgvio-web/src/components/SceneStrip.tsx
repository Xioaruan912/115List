import { useEffect, useState } from "react";
import type { PreviewFrame } from "../lib/playerPrefs";
import { formatClock } from "../lib/progress";

/** Renders a pre-decoded storyboard thumbnail (either a sprite tile slice or a single frame image). */
export function PreviewThumb({ frame, className }: { frame: PreviewFrame; className: string }) {
  if (frame.sprite) {
    const { cols, rows, col, row } = frame.sprite;
    const posX = cols > 1 ? (col / (cols - 1)) * 100 : 0;
    const posY = rows > 1 ? (row / (rows - 1)) * 100 : 0;
    return (
      <div
        role="img"
        aria-label="预览缩略图"
        data-testid="scrub-preview-thumb"
        className={`bg-black/50 ${className}`}
        style={{
          backgroundImage: `url("${frame.url}")`,
          backgroundSize: `${cols * 100}% ${rows * 100}%`,
          backgroundPosition: `${posX}% ${posY}%`,
          backgroundRepeat: "no-repeat",
        }}
      />
    );
  }
  return <img src={frame.url} alt="" data-testid="scrub-preview-thumb" className={className} />;
}

// Rank changes in the existing preview tiles. Never request the original video.
export function SceneStrip({ frames, seek }: { frames: PreviewFrame[]; seek: (at: number) => void }) {
  const [selected, setSelected] = useState<PreviewFrame[]>([]);
  useEffect(() => {
    if (frames.length < 3) return;
    let stop = false;
    const rank = async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 16;
      canvas.height = 9;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;
      const scores: { frame: PreviewFrame; score: number }[] = [];
      let prev: Uint8ClampedArray | undefined;
      let last = "";
      const img = new Image();
      for (const frame of frames) {
        if (frame.url !== last) {
          img.src = last = frame.url;
          await img.decode();
        }
        if (stop) return;
        const s = frame.sprite;
        const w = img.naturalWidth / (s?.cols || 1),
          h = img.naturalHeight / (s?.rows || 1);
        ctx.drawImage(img, (s?.col || 0) * w, (s?.row || 0) * h, w, h, 0, 0, 16, 9);
        const pixels = ctx.getImageData(0, 0, 16, 9).data;
        if (prev) {
          let score = 0;
          for (let i = 0; i < pixels.length; i += 4) score += Math.abs(pixels[i + 1] - prev[i + 1]);
          scores.push({ frame, score });
        }
        prev = pixels;
      }
      if (!stop)
        setSelected(
          scores
            .sort((a, b) => b.score - a.score)
            .slice(0, 6)
            .map((x) => x.frame)
            .sort((a, b) => a.at - b.at),
        );
    };
    void rank().catch(() => {
      if (!stop) setSelected(frames.slice(0, 6));
    });
    return () => {
      stop = true;
    };
  }, [frames]);
  if (!selected.length) return null;
  return (
    <section className="my-3">
      <h3 className="mb-2 text-sm">场景速览</h3>
      <div className="flex gap-2 overflow-x-auto">
        {selected.map((f) => (
          <button type="button" key={f.at} className="w-28 shrink-0 text-xs tabular" onClick={() => seek(f.at)}>
            <PreviewThumb frame={f} className="mb-1 aspect-video w-full rounded-[10px] object-cover" />
            {formatClock(f.at)}
          </button>
        ))}
      </div>
    </section>
  );
}
