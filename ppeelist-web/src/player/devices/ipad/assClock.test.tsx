import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { mountIpadAss } from "./assClock";
import { SubtitleLayer } from "../../../components/Subtitles";

const script = `[Script Info]
ScriptType: v4.00+
PlayResX: 640
PlayResY: 360
[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Arial,30,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,1,0,2,20,20,20,1
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,First
Dialogue: 0,0:00:04.00,0:00:06.00,Default,,0,0,0,,Second`;

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("follows iPad media time across stalled frame callbacks, HLS waits, backward jumps and track replacement", async () => {
  vi.stubGlobal("TextMetrics", class {});
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  const video = document.createElement("video");
  Object.defineProperties(video, {
    clientWidth: { value: 640 }, clientHeight: { value: 360 },
    videoWidth: { value: 640 }, videoHeight: { value: 360 },
    paused: { value: false, writable: true },
    requestVideoFrameCallback: { value: vi.fn(() => 1) },
    cancelVideoFrameCallback: { value: vi.fn() },
  });
  const seeking = vi.fn(), play = vi.fn(), failed = vi.fn();
  video.addEventListener("seeking", seeking);
  video.addEventListener("play", play);
  video.currentTime = 2;
  const client = new QueryClient();
  const layer = (delay = 0, text = script) => (
    <QueryClientProvider client={client}>
      <SubtitleLayer mountAss={mountIpadAss} video={video} track={{ format: "ass", name: "demo.ass", label: "demo", rank: 1 }}
        url="" localContent={text} delay={delay} lifted={false} onFailed={failed} />
    </QueryClientProvider>
  );
  const { container, rerender, unmount } = render(layer());
  const shown = () => container.querySelector(".ASS-box")?.textContent;
  await waitFor(() => { expect(failed).not.toHaveBeenCalled(); expect(shown()).toBe("First"); });
  video.currentTime = 5;
  fireEvent.timeUpdate(video);
  await waitFor(() => expect(shown()).toBe("Second"));
  fireEvent.waiting(video);
  video.currentTime = 2;
  fireEvent.timeUpdate(video);
  await waitFor(() => expect(shown()).toBe("First"));
  fireEvent.seeked(video);
  fireEvent.canPlay(video);
  expect(shown()).toBe("First");
  expect(seeking).not.toHaveBeenCalled();
  expect(play).not.toHaveBeenCalled();
  Object.defineProperty(video, "paused", { value: true });
  fireEvent.pause(video);
  rerender(layer(-3));
  expect(shown()).toBe("Second");
  rerender(layer(0, script.replace("First", "New")));
  await waitFor(() => expect(shown()).toBe("New"));
  expect(container.querySelectorAll(".ASS-box")).toHaveLength(1);
  unmount();
  fireEvent.playing(video);
  expect(container.querySelector(".ASS-box")).toBeNull();
});
