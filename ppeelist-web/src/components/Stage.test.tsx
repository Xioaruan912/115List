import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Stage } from "./Stage";

const { motionPrefs } = vi.hoisted(() => ({ motionPrefs: { reduced: false, lite: false } }));
vi.mock("../lib/lite", () => ({ useLite: () => motionPrefs.lite }));
vi.mock("motion/react", () => ({
  useReducedMotion: () => motionPrefs.reduced,
  motion: { div: ({ initial, children }: { initial: false | object; children: React.ReactNode }) => <div data-enter={initial === false ? "off" : "on"}>{children}</div> },
}));
vi.mock("./DirectoryView", () => ({ DirectoryView: ({ path }: { path: string }) => <button>{path}</button> }));

afterEach(cleanup);

it.each([
  { reduced: false, lite: false, enter: "on" },
  { reduced: true, lite: false, enter: "off" },
  { reduced: false, lite: true, enter: "off" },
])("unmounts the old directory and transfers focus with motion $enter", ({ reduced, lite, enter }) => {
  motionPrefs.reduced = reduced;
  motionPrefs.lite = lite;
  const { rerender } = render(<Stage path="/" />);
  screen.getByRole("button", { name: "/" }).focus();
  rerender(<Stage path="/media" />);
  expect(screen.queryByRole("button", { name: "/" })).toBeNull();
  const stage = screen.getByRole("main", { name: "文件列表" });
  expect(document.activeElement).toBe(stage);
  expect(stage.querySelectorAll("[data-enter]")).toHaveLength(1);
  expect(stage.querySelector("[data-enter]")?.getAttribute("data-enter")).toBe(enter);
  expect(screen.getByRole("button", { name: "/media" })).toBeTruthy();
});
