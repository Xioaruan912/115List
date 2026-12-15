import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useState } from "react";
import { Sheet } from "./Sheet";

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("labels the dialog, wraps Tab in both directions, and restores focus", async () => {
  function Demo() {
    const [open, setOpen] = useState(false);
    return <>
      <button onClick={() => setOpen(true)}>片库体检</button>
      <button>背景按钮</button>
      <Sheet title="检查片库" open={open} onClose={() => setOpen(false)}>
        <button>刷新</button><button disabled>不可用</button><button>完成</button>
      </Sheet>
    </>;
  }
  render(<Demo />);
  const opener = screen.getByRole("button", { name: "片库体检" });
  opener.focus();
  fireEvent.click(opener);
  await screen.findByRole("dialog", { name: "检查片库" });
  const close = screen.getByRole("button", { name: "关闭" });
  const done = screen.getByRole("button", { name: "完成" });
  done.focus();
  fireEvent.keyDown(done, { key: "Tab" });
  expect(document.activeElement).toBe(close);
  fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
  expect(document.activeElement).toBe(done);
  fireEvent.keyDown(done, { key: "Escape" });
  expect(document.activeElement).toBe(opener);
});

it("keeps a focus fallback and closes only the top sheet", async () => {
  function Demo() {
    const [inner, setInner] = useState(false);
    return <Sheet title="片库" open onClose={outerClose}>
      <button onClick={() => setInner(true)}>打开检查</button>
      <Sheet title="检查" open={inner} onClose={() => setInner(false)}>正在读取</Sheet>
    </Sheet>;
  }
  const outerClose = vi.fn();
  render(<Demo />);
  const opener = screen.getByRole("button", { name: "打开检查" });
  opener.focus();
  fireEvent.click(opener);
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("dialog", { name: "检查" })));
  fireEvent.keyDown(document.activeElement!, { key: "Tab" });
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "关闭" }));
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(outerClose).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(opener);
});
