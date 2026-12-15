export type ClientOS = "ios" | "android" | "windows" | "macos" | "linux";

export interface ExternalPlayerOption {
  id: string;
  label: string;
  href: string;
  badge?: string;
  os: ClientOS[];
  kind?: "stream" | "connector";
}

function base64UrlUtf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Detect the user's OS/device family from User-Agent and touch capabilities. */
export function detectClientOS(
  ua = typeof navigator !== "undefined" ? navigator.userAgent : "",
  maxTouchPoints = typeof navigator !== "undefined" ? (navigator.maxTouchPoints ?? 0) : 0,
): { os: ClientOS; label: string } {
  if (/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && maxTouchPoints > 1)) {
    return { os: "ios", label: "iOS / iPadOS" };
  }
  if (/Android/i.test(ua)) {
    return { os: "android", label: "Android" };
  }
  if (/Win/i.test(ua)) {
    return { os: "windows", label: "Windows" };
  }
  if (/Mac/i.test(ua)) {
    return { os: "macos", label: "macOS" };
  }
  return { os: "linux", label: "Linux" };
}

/** Build Rodel Player (小幻影视) connector import URI for the current OpenList server. */
export function rodelPlayerImportHref(opts: {
  serverOrigin?: string;
  siteTitle?: string;
  username?: string;
} = {}): string {
  const origin = opts.serverOrigin || (typeof window !== "undefined" ? window.location.origin : "");
  try {
    const u = new URL(origin);
    const params = new URLSearchParams({
      type: "openlist",
      title: opts.siteTitle || "ppeelist",
      scheme: u.protocol.replace(":", "") || "https",
      host: u.hostname,
    });
    if (u.port) params.set("port", u.port);
    if (opts.username) params.set("username", opts.username);
    return `rodelplayer://import?${params.toString()}`;
  } catch {
    return "rodelplayer://import?type=openlist";
  }
}

/** Build device-specific external player deep links, sorted with user's preferred player first. */
export function buildExternalPlayers(opts: {
  streamUrl: string;
  subUrl?: string;
  title?: string;
  siteTitle?: string;
  serverOrigin?: string;
  username?: string;
  preferred?: string;
  os?: ClientOS;
}): ExternalPlayerOption[] {
  const os = opts.os ?? detectClientOS().os;
  const url = opts.streamUrl;
  const encoded = encodeURIComponent(url);
  const encodedTitle = encodeURIComponent(opts.title || "video");
  const mpvHref = `mpv://play/${base64UrlUtf8(url)}${opts.subUrl ? `?subfile=${base64UrlUtf8(opts.subUrl)}` : ""}`;
  const rodelHref = rodelPlayerImportHref({
    serverOrigin: opts.serverOrigin,
    siteTitle: opts.siteTitle,
    username: opts.username,
  });

  let list: ExternalPlayerOption[];
  switch (os) {
    case "windows":
      list = [
        { id: "potplayer", label: "PotPlayer", href: `potplayer://${url}`, os: ["windows"], kind: "stream" },
        { id: "vlc", label: "VLC", href: `vlc://${url}`, os: ["windows"], kind: "stream" },
        { id: "rodel", label: "小幻影视", href: rodelHref, badge: "接入媒体库", os: ["windows"], kind: "connector" },
        { id: "mpv", label: "MPV", href: mpvHref, os: ["windows"], kind: "stream" },
        { id: "ddplay", label: "弹弹play", href: `ddplay:${encoded}`, os: ["windows"], kind: "stream" },
        { id: "stellar", label: "恒星播放器", href: `stellar://play/${url}`, os: ["windows"], kind: "stream" },
        { id: "figplayer", label: "Fig Player", href: `figplayer://weblink?url=${url}`, os: ["windows"], kind: "stream" },
      ];
      break;
    case "ios":
      list = [
        { id: "senplayer", label: "SenPlayer", href: `senplayer://x-callback-url/play?url=${encoded}`, os: ["ios"], kind: "stream" },
        { id: "infuse", label: "Infuse", href: `infuse://x-callback-url/play?url=${encoded}`, os: ["ios"], kind: "stream" },
        { id: "vidhub", label: "VidHub", href: `open-vidhub://x-callback-url/open?url=${encoded}`, os: ["ios"], kind: "stream" },
        { id: "fileball", label: "Fileball", href: `filebox://play?url=${url}`, os: ["ios"], kind: "stream" },
        { id: "outplayer", label: "Outplayer", href: `outplayer://x-callback-url/play?url=${encoded}`, os: ["ios"], kind: "stream" },
        { id: "nplayer", label: "nPlayer", href: `nplayer-${url}`, os: ["ios"], kind: "stream" },
        { id: "vlc", label: "VLC", href: `vlc-x-callback://x-callback-url/stream?url=${encoded}`, os: ["ios"], kind: "stream" },
      ];
      break;
    case "macos":
      list = [
        { id: "iina", label: "IINA", href: `iina://weblink?url=${encoded}`, os: ["macos"], kind: "stream" },
        { id: "infuse", label: "Infuse", href: `infuse://x-callback-url/play?url=${encoded}`, os: ["macos"], kind: "stream" },
        { id: "vidhub", label: "VidHub", href: `open-vidhub://x-callback-url/open?url=${encoded}`, os: ["macos"], kind: "stream" },
        { id: "senplayer", label: "SenPlayer", href: `senplayer://x-callback-url/play?url=${encoded}`, os: ["macos"], kind: "stream" },
        { id: "omniplayer", label: "OmniPlayer", href: `omniplayer://weblink?url=${url}`, os: ["macos"], kind: "stream" },
        { id: "fileball", label: "Fileball", href: `filebox://play?url=${url}`, os: ["macos"], kind: "stream" },
        { id: "mpv", label: "MPV", href: mpvHref, os: ["macos"], kind: "stream" },
        { id: "vlc", label: "VLC", href: `vlc://${url}`, os: ["macos"], kind: "stream" },
      ];
      break;
    case "android":
      list = [
        { id: "vlc", label: "VLC", href: `intent:${url}#Intent;package=org.videolan.vlc;type=video/*;S.title=${encodedTitle};end`, os: ["android"], kind: "stream" },
        { id: "mxplayer", label: "MX Player", href: `intent:${url}#Intent;package=com.mxtech.videoplayer.ad;type=video/*;S.title=${encodedTitle};end`, os: ["android"], kind: "stream" },
        { id: "mxplayer-pro", label: "MX Player Pro", href: `intent:${url}#Intent;package=com.mxtech.videoplayer.pro;type=video/*;S.title=${encodedTitle};end`, os: ["android"], kind: "stream" },
        { id: "nplayer", label: "nPlayer", href: `nplayer-${url}`, os: ["android"], kind: "stream" },
        { id: "mpv", label: "MPV", href: `mpv://${encoded}`, os: ["android"], kind: "stream" },
        { id: "system", label: "系统播放器", href: `intent:${url}#Intent;type=video/*;S.title=${encodedTitle};end`, os: ["android"], kind: "stream" },
      ];
      break;
    default:
      list = [
        { id: "mpv", label: "MPV", href: mpvHref, os: ["linux"], kind: "stream" },
        { id: "vlc", label: "VLC", href: `vlc://${url}`, os: ["linux"], kind: "stream" },
      ];
      break;
  }

  const pref = opts.preferred?.trim();
  if (!pref) return list;
  return [...list].sort((a, b) => {
    const aHit = a.label === pref && a.kind !== "connector";
    const bHit = b.label === pref && b.kind !== "connector";
    return aHit === bHit ? 0 : aHit ? -1 : 1;
  });
}

/** Download a single-entry .m3u playlist file for desktop players without browser scheme registration. */
export function downloadM3uPlaylist(title: string, streamUrl: string): void {
  const safe = (title || "video").replace(/[\\/:*?"<>|]/g, "_").trim() || "video";
  const body = `#EXTM3U\n#EXTINF:-1,${title || safe}\n${streamUrl}\n`;
  const blob = new Blob([body], { type: "audio/x-mpegurl;charset=utf-8" });
  const href = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = href;
  a.download = `${safe}.m3u`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(href), 2000);
}
