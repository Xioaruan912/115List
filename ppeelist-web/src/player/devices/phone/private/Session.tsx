import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import type { usePrivatePrivacy } from "../../../../components/ShortTools";
import { connectionHints, preloadLevel } from "../../../../lib/playbackHealth";
import { defaults, phoneBudget, type Options } from "./policy";
const key = "ppeelist:phone-private:v1";
export const hidePrivate = () => window.dispatchEvent(new Event("private-hide"));
export function budget() {
  const link = connectionHints() as { type?: string } | undefined;
  return navigator.onLine === false ? "off" : phoneBudget(preloadLevel(), link?.type);
}
function createSession() {
  let prefs = { ...defaults };
  try {
    const data = JSON.parse(localStorage.getItem(key) || "{}");
    for (const k of Object.keys(defaults) as (keyof Options)[]) {
      if (typeof data[k] === typeof defaults[k]) Object.assign(prefs, { [k]: data[k] });
    }
  } catch {
    /* temporary defaults */
  }
  const listeners = new Set<() => void>();
  let sessionMute = true;
  const session = {
    shield: false,
    incognito: false,
    level: 1,
    draft: {} as Record<string, unknown>,
    scores: new Map<string, number>(),
    skip: new Set<string>(),
    reset() {
      session.scores.clear();
      session.skip.clear();
      session.draft = {};
      sessionMute = true;
    },
    get: () => prefs,
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    set(patch: Partial<Options>) {
      if (session.incognito || session.shield) return;
      prefs = { ...prefs, ...patch };
      try {
        localStorage.setItem(key, JSON.stringify(prefs));
      } catch {
        /* memory only */
      }
      listeners.forEach((fn) => fn());
    },
    sound() {
      return {
        volume: 1,
        muted: prefs.sound === "remember" ? prefs.muted : prefs.sound === "always" || sessionMute,
      };
    },
    hear(muted: boolean) {
      sessionMute = muted;
      if (prefs.sound === "remember" && !session.shield) session.set({ muted });
    },
  };
  return session;
}
export type PhoneSession = ReturnType<typeof createSession>;
type Privacy = ReturnType<typeof usePrivatePrivacy>;
export const PrivatePhone = createContext<{ session: PhoneSession; privacy: Privacy; covered: boolean } | null>(
  null,
);
export function usePrivateSession(active: boolean, privacy: Privacy) {
  const session = useMemo(() => (active ? createSession() : null), [active]);
  const [covered, setCovered] = useState(false);
  useEffect(() => {
    if (!session) return;
    session.incognito = privacy.incognito;
    if (privacy.incognito) session.reset();
  }, [session, privacy.incognito]);
  useEffect(() => {
    if (!session) {
      setCovered(false);
      return;
    }
    const cover = () => {
      if (session.shield) return;
      session.shield = true;
      setCovered(true);
      document.querySelectorAll<HTMLMediaElement>("video,audio").forEach((v) => {
        v.muted = true;
        v.pause();
      });
      if (navigator.mediaSession) navigator.mediaSession.metadata = null;
      if (document.pictureInPictureElement) void document.exitPictureInPicture().catch(() => {});
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    };
    const visibility = () => {
      if (document.hidden) cover();
    };
    const block = (e: Event) => {
      if ((session.shield || document.hidden) && e.target instanceof HTMLMediaElement) {
        e.target.muted = true;
        e.target.pause();
      }
    };
    let fingers: { x: number; y: number; id: number }[] = [];
    let start = 0;
    const cancel = () => {
      fingers = [];
    };
    const down = (e: TouchEvent) => {
      if (e.touches.length === 1) start = performance.now();
      if (!session.get().twoTap || e.touches.length !== 2) return cancel();
      if (e.changedTouches.length === 2) start = performance.now();
      if (performance.now() - start > 140) return cancel();
      fingers = Array.from(e.touches, (t) => ({ x: t.clientX, y: t.clientY, id: t.identifier }));
    };
    const move = (e: TouchEvent) => {
      for (const t of Array.from(e.changedTouches)) {
        const f = fingers.find((p) => p.id === t.identifier);
        if (!f || Math.hypot(t.clientX - f.x, t.clientY - f.y) > 10) cancel();
      }
    };
    const end = (e: TouchEvent) => {
      move(e);
      if (!fingers.length || e.touches.length) return;
      cancel();
      if (performance.now() - start < 255) {
        if (e.cancelable) e.preventDefault();
        e.stopPropagation();
        hidePrivate();
      }
    };
    const events = new AbortController();
    const opts = { capture: true, signal: events.signal };
    document.addEventListener("visibilitychange", visibility, opts);
    document.addEventListener("play", block, opts);
    document.addEventListener("touchstart", down, opts);
    document.addEventListener("touchmove", move, opts);
    document.addEventListener("touchend", end, { ...opts, passive: false });
    document.addEventListener("touchcancel", cancel, opts);
    const keys = (e: KeyboardEvent) => {
      if (!session.shield) return;
      const root = document.getElementById("phone-cover");
      if (e.key === "Escape") {
        e.stopPropagation();
        hidePrivate();
        return;
      }
      if (e.key === "Tab") {
        e.stopPropagation();
        e.preventDefault();
        const buttons = root?.querySelectorAll("button");
        if (buttons?.length) buttons[document.activeElement === buttons[0] ? 1 : 0]?.focus();
        return;
      }
      if (!root?.contains(e.target as Node)) {
        e.stopPropagation();
        e.preventDefault();
        root?.querySelector("button")?.focus();
      }
    };
    window.addEventListener("keydown", keys, opts);
    window.addEventListener("pagehide", cover, opts);
    window.addEventListener("private-hide", cover, opts);
    visibility();
    return () => {
      events.abort();
      session.reset();
    };
  }, [session]);
  const curtain =
    session &&
    covered &&
    createPortal(
      <div
        id="phone-cover"
        role="dialog"
        aria-modal="true"
        aria-label="内容已遮挡"
        className="fixed inset-0 z-[20000] grid place-content-center gap-4 bg-black text-white"
        onKeyDown={(e) => {
          e.stopPropagation();
        }}
      >
        <button
          type="button"
          autoFocus
          className="btn btn-primary h-12 min-w-40"
          onClick={() => {
            if (!document.hidden) {
              session.shield = false;
              setCovered(false);
            }
          }}
        >
          返回查看
        </button>
        <button type="button" className="btn h-12" onClick={hidePrivate}>
          返回文件
        </button>
      </div>,
      document.body,
    );
  return { value: session ? { session, privacy, covered } : null, curtain };
}
const noop = () => () => {};
const fallback = () => defaults;
export function usePhoneOptions(session?: PhoneSession) {
  return useSyncExternalStore(session?.subscribe ?? noop, session?.get ?? fallback, fallback);
}
export function PhoneOptions() {
  const phone = useContext(PrivatePhone);
  const opts = usePhoneOptions(phone?.session);
  if (!phone || phone.privacy.incognito) return null;
  const { set } = phone.session;
  return (
    <div className="grid gap-2 border-t border-current/10 pt-2">
      {(
        [
          [
            "hand",
            "常用手",
            [
              ["right", "右手"],
              ["left", "左手"],
            ],
          ],
          [
            "sound",
            "打开播放器",
            [
              ["always", "始终静音启动"],
              ["session", "本次首次静音"],
              ["remember", "记住静音状态"],
            ],
          ],
          [
            "action",
            "短视频双击",
            [
              ["star", "收藏"],
              ["pause", "播放或暂停"],
              ["seek", "左右快退快进"],
              ["off", "关闭"],
            ],
          ],
          [
            "hold",
            "长按倍速",
            [
              ["1.5", "1.5×"],
              ["2", "2×"],
              ["2.5", "2.5×"],
              ["3", "3×"],
            ],
          ],
        ] as const
      ).map(([name, title, choices]) => (
        <label key={name} className="flex min-h-11 items-center justify-between gap-2">
          {title}
          <select
            className="field h-11 max-w-44"
            value={opts[name]}
            onChange={(e) => set({ [name]: name === "hold" ? Number(e.target.value) : e.target.value })}
          >
            {choices.map(([v, t]) => (
              <option key={v} value={v}>
                {t}
              </option>
            ))}
          </select>
        </label>
      ))}
      {(
        [
          ["twoTap", "双指轻点隐藏并退出"],
          ["light", "左侧滑动调亮度"],
          ["smartCrop", "短视频智能裁黑边"],
        ] as const
      ).map(([name, title]) => (
        <label key={name} className="flex min-h-11 items-center justify-between">
          {title}
          <input
            className="size-5 accent-accent"
            type="checkbox"
            checked={opts[name]}
            onChange={(e) => set({ [name]: e.target.checked })}
          />
        </label>
      ))}
    </div>
  );
}
