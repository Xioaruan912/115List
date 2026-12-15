import { afterEach, describe, expect, it } from "vitest";
import { migrateLegacyWebStorage } from "./storageCompat";

describe("migrateLegacyWebStorage", () => {
  afterEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it("migrates legacy tgvio-web:* keys to ppeelist:* and removes old keys", () => {
    localStorage.setItem("tgvio-web:progress", JSON.stringify({ "/movie.mkv": { time: 120, duration: 600, at: 1 } }));
    localStorage.setItem("tgvio-web:theme", "dark");
    localStorage.setItem("tgvio-web:prefs", JSON.stringify({ state: { theme: "dark" }, version: 0 }));
    localStorage.setItem("tgvio-web:profile:1", "p1");
    sessionStorage.setItem("tgvio-web:brightness", "0.7");

    migrateLegacyWebStorage(true);

    expect(localStorage.getItem("ppeelist:progress")).toContain("/movie.mkv");
    expect(localStorage.getItem("ppeelist:theme")).toBe("dark");
    expect(localStorage.getItem("ppeelist:prefs")).toContain("dark");
    expect(localStorage.getItem("ppeelist:profile:1")).toBe("p1");
    expect(sessionStorage.getItem("ppeelist:brightness")).toBe("0.7");

    expect(localStorage.getItem("tgvio-web:progress")).toBeNull();
    expect(localStorage.getItem("tgvio-web:theme")).toBeNull();
    expect(localStorage.getItem("tgvio-web:prefs")).toBeNull();
    expect(localStorage.getItem("tgvio-web:profile:1")).toBeNull();
    expect(sessionStorage.getItem("tgvio-web:brightness")).toBeNull();
  });

  it("does not overwrite existing ppeelist:* keys when both exist", () => {
    localStorage.setItem("tgvio-web:theme", "light");
    localStorage.setItem("ppeelist:theme", "dark");

    migrateLegacyWebStorage(true);

    expect(localStorage.getItem("ppeelist:theme")).toBe("dark");
    expect(localStorage.getItem("tgvio-web:theme")).toBeNull();
  });
});
