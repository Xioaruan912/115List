import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SubtitleLayer, SubtitleMenu } from "./Subtitles";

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

it("applies compact sizing/lift classes and mirrors cues to a single native TextTrack during native PiP", async () => {
  const cues: Array<{ startTime: number; endTime: number; text: string }> = [];
  const fakeTrack = {
    mode: "disabled" as TextTrackMode,
    cues: cues as unknown as TextTrackCueList,
    addCue(c: { startTime: number; endTime: number; text: string }) {
      cues.push(c);
    },
    removeCue(c: { startTime: number; endTime: number; text: string }) {
      const idx = cues.indexOf(c);
      if (idx >= 0) cues.splice(idx, 1);
    },
  };
  const addTextTrack = vi.fn().mockReturnValue(fakeTrack);
  const origVTTCue = (globalThis as { VTTCue?: unknown }).VTTCue;
  class MockVTTCue {
    constructor(public startTime: number, public endTime: number, public text: string) {}
  }
  vi.stubGlobal("VTTCue", MockVTTCue);
  try {
    const video = document.createElement("video");
    Object.defineProperty(video, "currentTime", { value: 5 });
    Object.defineProperty(video, "addTextTrack", { value: addTextTrack });
    const srt = "1\n00:00:01,000 --> 00:00:10,000\n你好，小窗\n";
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <SubtitleLayer
          video={video}
          track={{ name: "zh.srt", label: "简体中文", format: "srt", rank: 4 }}
          url=""
          localContent={srt}
          delay={0}
          lifted
          compact
          nativePipActive={false}
          onFailed={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const cueEl = await screen.findByText("你好，小窗");
    expect(cueEl.className).toContain("cqw");
    expect(cueEl.parentElement?.getAttribute("data-compact")).toBe("true");
    expect(addTextTrack).not.toHaveBeenCalled();

    rerender(
      <QueryClientProvider client={qc}>
        <SubtitleLayer
          video={video}
          track={{ name: "zh.srt", label: "简体中文", format: "srt", rank: 4 }}
          url=""
          localContent={srt}
          delay={1.5}
          lifted={false}
          compact
          nativePipActive
          onFailed={vi.fn()}
        />
      </QueryClientProvider>,
    );

    expect(addTextTrack).toHaveBeenCalledTimes(1);
    expect(fakeTrack.mode).toBe("showing");
    expect(cues).toHaveLength(1);
    expect(cues[0].startTime).toBeCloseTo(2.5, 2);
    expect(cues[0].endTime).toBeCloseTo(11.5, 2);
    expect(cues[0].text).toBe("你好，小窗");

    rerender(
      <QueryClientProvider client={qc}>
        <SubtitleLayer
          video={video}
          track={{ name: "zh.srt", label: "简体中文", format: "srt", rank: 4 }}
          url=""
          localContent={srt}
          delay={1.5}
          lifted={false}
          compact={false}
          nativePipActive={false}
          onFailed={vi.fn()}
        />
      </QueryClientProvider>,
    );

    expect(addTextTrack).toHaveBeenCalledTimes(1);
    expect(fakeTrack.mode).toBe("disabled");
    expect(cues).toHaveLength(0);
  } finally {
    if (origVTTCue === undefined) {
      delete (globalThis as { VTTCue?: unknown }).VTTCue;
    } else {
      vi.stubGlobal("VTTCue", origVTTCue);
    }
  }
});
