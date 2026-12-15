import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SubtitleMenu } from "./Subtitles";

afterEach(cleanup);

it.each(["ass", "srt", "vtt"] as const)("toggles the backing for %s without resetting size or position", format => {
  const track = { format, name: "sample." + format, label: "双语", rank: 0 };
  const onStyle = vi.fn();
  const menu = (bg: boolean) => (
    <SubtitleMenu tracks={[track]} current={track} open onOpen={vi.fn()} onPick={vi.fn()}
      delay={0} onDelay={vi.fn()} style={{ size: "lg", bottom: "low", bg }} onStyle={onStyle} />
  );
  const { rerender } = render(menu(false));
  const toggle = screen.getByRole("switch", { name: "半透明底衬" });
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(Boolean(screen.queryByText("字号"))).toBe(format !== "ass");
  fireEvent.click(toggle);
  expect(onStyle).toHaveBeenCalledWith({ size: "lg", bottom: "low", bg: true });
  rerender(menu(true));
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(toggle);
  expect(onStyle).toHaveBeenLastCalledWith({ size: "lg", bottom: "low", bg: false });
});
