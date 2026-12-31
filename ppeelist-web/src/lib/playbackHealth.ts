export function bufferAhead(video: Pick<HTMLMediaElement, "currentTime" | "buffered">): number {
  const { currentTime, buffered } = video;
  for (let i = 0; i < buffered.length; i++) {
    if (buffered.start(i) <= currentTime && buffered.end(i) >= currentTime) return buffered.end(i) - currentTime;
  }
  return 0;
}

export interface LinkHints {
  effectiveType?: string;
  saveData?: boolean;
  downlink?: number;
}
export function connectionHints() {
  return (navigator as Navigator & {connection?: LinkHints & EventTarget}).connection;
}

export function isSaveDataEnabled(hints: LinkHints | undefined = connectionHints()): boolean {
  return Boolean(hints?.saveData);
}

export function preloadLevel(hints: LinkHints | undefined = connectionHints(), memory = (navigator as Navigator & {deviceMemory?: number}).deviceMemory,
  cores = navigator.hardwareConcurrency): "off" | "light" | "full" {
  if (hints?.saveData || hints?.effectiveType?.includes("2g") || (hints?.downlink && hints.downlink < 1)) return "off";
  if (hints?.effectiveType === "3g" || (hints?.downlink && hints.downlink < 3) || (memory && memory < 4) || (cores && cores < 4)) return "light";
  return "full";
}

// One viewer session, in memory only. No media identifiers, URLs or per-frame logs.
export class PlaybackClock {
  firstFrame: number | null = null;
  stalls = 0;
  failures = 0;
  private stalledAt: number | null = null;
  private elapsed = 0;
  private readonly opened = performance.now();

  frame(now = performance.now()) {
    this.firstFrame ??= now - this.opened;
  }
  wait(now = performance.now()) {
    if (this.firstFrame !== null && this.stalledAt === null) {
      this.stalledAt = now;
      this.stalls++;
    }
  }
  endWait(now = performance.now()) {
    this.elapsed = this.waited(now);
    this.stalledAt = null;
  }
  waited(now = performance.now()) {
    return this.elapsed + (this.stalledAt === null ? 0 : now - this.stalledAt);
  }
}
