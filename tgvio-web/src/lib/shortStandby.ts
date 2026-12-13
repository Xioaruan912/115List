import type Hls from "hls.js";
import type { ShortItem, ShortsPlayResp } from "../api/shorts";
import { apiBase } from "./config";
import { createOptimizedHls, preloadHlsModule, resolveCloudStream } from "./hlsPrewarm";
import { shortIdentity } from "./shortsPlayback";

// Paused, muted decoder for one neighbour only. It never enters the active
// player's event handlers or records views until explicitly claimed.
export class ShortStandby {
  private readonly id: string;
  private claimed = false;
  private disposed = false;
  private readonly at = performance.now();
  hls?: Hls;

  constructor(readonly video: HTMLVideoElement, item: ShortItem, readonly info: ShortsPlayResp, readonly pref: string) {
    this.id = shortIdentity(item);
  }

  async prepare(size?: number) {
    const v = this.video;
    const stream = resolveCloudStream(this.info.ticket, this.info.qualities, this.pref);
    v.muted = true;
    v.playsInline = true;
    v.preload = "metadata";
    v.addEventListener("error", this.discard);
    if (stream.mode === "none") {
      if (!this.info.origin_url) return this.discard();
      // Never fetch a whole large original for speculative playback.
      if (size && size <= 8 * 1024 * 1024) v.preload = "auto";
      v.src = apiBase + this.info.origin_url;
    } else if (v.canPlayType("application/vnd.apple.mpegurl") && /Apple/.test(navigator.vendor)) {
      v.src = stream.playlistUrl;
    } else {
      const HlsCtor = await preloadHlsModule();
      if (this.disposed || this.claimed) return;
      if (!HlsCtor.isSupported()) return this.discard();
      const hls = this.hls = createOptimizedHls(HlsCtor, "short");
      // A single startup fragment is enough. Restore normal limits on takeover.
      hls.config.maxBufferLength = 1;
      hls.config.maxMaxBufferLength = 1;
      hls.on(HlsCtor.Events.ERROR, (_event, data) => { if (data.fatal) this.discard(); });
      hls.loadSource(stream.playlistUrl);
      hls.attachMedia(v);
    }
  }

  matches(item: ShortItem | undefined, pref: string): boolean {
    return !this.disposed && !!item && this.id === shortIdentity(item) && this.pref === pref;
  }

  take(item: ShortItem, pref: string) {
    const v = this.video;
    if (this.disposed || this.claimed || this.id !== shortIdentity(item) || pref !== this.pref ||
        performance.now() - this.at > 90_000 || v.error || v.readyState < 2 || document.hidden) return null;
    this.claimed = true;
    v.removeEventListener("error", this.discard);
    if (this.hls) {
      this.hls.config.maxBufferLength = 45;
      this.hls.config.maxMaxBufferLength = 90;
    }
    return this;
  }

  discard = () => { if (!this.claimed) this.release(); };

  release() {
    if (this.disposed) return;
    this.disposed = true;
    this.video.removeEventListener("error", this.discard);
    this.hls?.destroy();
    this.video.pause();
    this.video.removeAttribute("src");
    this.video.load();
  }
}
