import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_STEALTH_HOLD_MS, useStealthTrigger } from "./useStealthTrigger";

function Harness({ enabled = true, onTrigger, onNormal }: {
  enabled?: boolean;
  onTrigger: () => void;
  onNormal: () => void;
}) {
  const trigger = useStealthTrigger(enabled, onTrigger);
  return (
    <button
      type="button"
      {...trigger.pointerProps}
      onClick={() => trigger.handleClick(onNormal)}
    >
      target
    </button>
  );
}

describe("useStealthTrigger", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("defaults to a 5-second hold so brief presses do not accidentally trigger", () => {
    expect(DEFAULT_STEALTH_HOLD_MS).toBe(5000);
    const onTrigger = vi.fn();
    const onNormal = vi.fn();
    const { getByRole } = render(<Harness onTrigger={onTrigger} onNormal={onNormal} />);
    const btn = getByRole("button");

    fireEvent.pointerDown(btn, { button: 0, pointerType: "touch", clientX: 10, clientY: 10 });
    act(() => { vi.advanceTimersByTime(4900); });
    expect(onTrigger).not.toHaveBeenCalled();

    fireEvent.pointerUp(btn);
    fireEvent.click(btn);
    expect(onTrigger).not.toHaveBeenCalled();
    expect(onNormal).toHaveBeenCalledTimes(1);
  });

  it("fires trigger at 5000ms and suppresses the trailing click", () => {
    const onTrigger = vi.fn();
    const onNormal = vi.fn();
    const { getByRole } = render(<Harness onTrigger={onTrigger} onNormal={onNormal} />);
    const btn = getByRole("button");

    fireEvent.pointerDown(btn, { button: 0, pointerType: "touch", clientX: 10, clientY: 10 });
    act(() => { vi.advanceTimersByTime(5000); });
    expect(onTrigger).toHaveBeenCalledTimes(1);

    fireEvent.pointerUp(btn);
    fireEvent.click(btn);
    expect(onNormal).not.toHaveBeenCalled();
  });
});
