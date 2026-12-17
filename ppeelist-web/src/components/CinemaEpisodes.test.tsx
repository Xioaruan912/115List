import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CinemaEpisodes } from "./CinemaEpisodes";

afterEach(cleanup);

it("opens the current episode range and distinguishes missing and future episodes", async () => {
  const play = vi.fn();
  const find = vi.fn();
  const episodes = Array.from({ length: 16 }, (_, i) => ({
    episode: i + 1, file: i < 14 ? (i + 1) + ".mkv" : undefined, air: i === 15 ? "2999-12-30" : i === 14 ? "2001-01-01" : undefined,
  }));
  render(<CinemaEpisodes dir="/test" current="14.mkv" episodes={episodes} canFind onPlay={play} onFind={find} />);
  expect(screen.getByLabelText("集数范围").getAttribute("data-value")).toBe("1");
  fireEvent.click(screen.getByLabelText("集数范围"));
  fireEvent.click(await screen.findByRole("menuitem", { name: /第 1 - 12 集/ }));
  expect(screen.getByLabelText("集数范围").getAttribute("data-value")).toBe("0");
  fireEvent.click(screen.getByLabelText("集数范围"));
  fireEvent.click(await screen.findByRole("menuitem", { name: /第 13 - 16 集/ }));
  fireEvent.click(screen.getByText("第 14 集"));
  expect(play).toHaveBeenCalledWith("14.mkv");
  expect(screen.getByText(/2999/).closest("button")?.disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: /缺集/ }));
  expect(screen.queryByText(/2999/)).toBeNull();
  fireEvent.click(screen.getByText("找本集"));
  expect(find).toHaveBeenCalledWith(15);
});

it("offers no search actions when resources are disabled", () => {
  render(<CinemaEpisodes dir="/test" episodes={[{episode: 1}]} canFind={false} onPlay={vi.fn()} onFind={vi.fn()} />);
  expect(screen.getByText("未下载").closest("button")?.disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: /未看完/ }));
  expect(screen.getByRole("status").textContent).toContain("没有未看完");
});

it("does not offer unknown dates as confirmed missing episodes", () => {
  render(<CinemaEpisodes dir="/test" episodes={[{episode: 1}, {episode: 2, air: "2024-02-30"}]} canFind onPlay={vi.fn()} onFind={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: /缺集/ }));
  expect(screen.getByRole("status").textContent).toContain("暂无缺集");
  expect(screen.queryByText("找本集")).toBeNull();
});
