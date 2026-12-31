import type ASS from "assjs";

// ASS.js normally mixes frame metadata with currentTime and stops its frame
// loop on waiting. Native HLS can advance without another frame/playing event.
// Use its animation-frame path with a source-less clock. Never dispatch fake
// playback events on the real video (progress, intro skip and danmaku use it).
export function mountIpadAss(Ass: typeof ASS, script: string, video: HTMLVideoElement, box: HTMLElement) {
  const clock = video.ownerDocument.createElement("video");
  Object.defineProperties(clock, {
    requestVideoFrameCallback: { value: undefined },
    currentTime: { get: () => video.currentTime },
    paused: { get: () => video.paused },
    videoWidth: { get: () => video.videoWidth },
    videoHeight: { get: () => video.videoHeight },
    clientWidth: { get: () => video.clientWidth },
    clientHeight: { get: () => video.clientHeight },
  });
  const ass = new Ass(script, clock, { container: box, resampling: "video_height" });
  let running = false;
  let last = video.currentTime;
  const stop = () => {
    if (running) clock.dispatchEvent(new Event("pause"));
    running = false;
    last = video.currentTime;
  };
  const sync = (event?: Event) => {
    const now = video.currentTime;
    const moved = now !== last;
    // Reset the dialogue cursor on jumps including HLS discontinuities with
    // no seeked event. Forward the reset only to the renderer.
    if (event && (event.type !== "timeupdate" || now < last || (!running && moved))) {
      clock.dispatchEvent(new Event("seeking"));
    }
    last = now;
    if (video.paused || video.ended || video.seeking) stop();
    else if (!running && (moved || event?.type !== "timeupdate")) {
      clock.dispatchEvent(new Event("playing"));
      running = true;
    }
  };
  const startEvents = ["playing", "seeked", "canplay", "timeupdate", "webkitendfullscreen"];
  const stopEvents = ["waiting", "pause", "ended", "seeking"];
  for (const name of startEvents) video.addEventListener(name, sync);
  for (const name of stopEvents) video.addEventListener(name, stop);
  video.ownerDocument.addEventListener("visibilitychange", sync);
  sync();
  return {
    set delay(value: number) { ass.delay = value; },
    destroy() {
      for (const name of startEvents) video.removeEventListener(name, sync);
      for (const name of stopEvents) video.removeEventListener(name, stop);
      video.ownerDocument.removeEventListener("visibilitychange", sync);
      ass.destroy();
    },
  };
}
