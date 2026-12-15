import { describe, expect, it } from "vitest";
import { buildExternalPlayers, detectClientOS, rodelPlayerImportHref } from "./externalPlayers";

describe("detectClientOS", () => {
  it("recognizes Windows, iOS/iPadOS, macOS, Android, and Linux", () => {
    expect(detectClientOS("Mozilla/5.0 (Windows NT 10.0; Win64; x64)").os).toBe("windows");
    expect(detectClientOS("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)").os).toBe("ios");
    expect(detectClientOS("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", 5).os).toBe("ios");
    expect(detectClientOS("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", 0).os).toBe("macos");
    expect(detectClientOS("Mozilla/5.0 (Linux; Android 14; Pixel 8)").os).toBe("android");
    expect(detectClientOS("Mozilla/5.0 (X11; Linux x86_64)").os).toBe("linux");
  });
});

describe("buildExternalPlayers", () => {
  it("surfaces Windows players including PotPlayer, VLC, 小幻影视, 弹弹play, and 恒星播放器", () => {
    const list = buildExternalPlayers({
      streamUrl: "https://file.722225.xyz/play?a=1",
      serverOrigin: "https://file.722225.xyz",
      siteTitle: "ppeelist",
      username: "admin",
      os: "windows",
    });
    const labels = list.map(p => p.label);
    expect(labels).toContain("PotPlayer");
    expect(labels).toContain("VLC");
    expect(labels).toContain("小幻影视");
    expect(labels).toContain("弹弹play");
    expect(labels).toContain("恒星播放器");
    const rodel = list.find(p => p.label === "小幻影视")!;
    expect(rodel.kind).toBe("connector");
    expect(rodel.href).toContain("rodelplayer://import?");
    expect(rodel.href).toContain("type=openlist");
    expect(rodel.href).toContain("host=file.722225.xyz");
  });

  it("surfaces iOS players with SenPlayer, Infuse, VidHub, Fileball, Outplayer, and VLC", () => {
    const list = buildExternalPlayers({
      streamUrl: "https://file.722225.xyz/play?a=1",
      os: "ios",
    });
    const labels = list.map(p => p.label);
    expect(labels.slice(0, 3)).toEqual(["SenPlayer", "Infuse", "VidHub"]);
    expect(labels).toContain("Fileball");
    expect(labels).toContain("Outplayer");
    expect(labels).toContain("VLC");
  });

  it("builds valid rodelplayer:// connector URL with optional port", () => {
    const href = rodelPlayerImportHref({ serverOrigin: "http://192.168.1.10:5244", siteTitle: "Home" });
    expect(href).toContain("scheme=http");
    expect(href).toContain("host=192.168.1.10");
    expect(href).toContain("port=5244");
  });
});
