import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { Menu, type MenuEntry } from "./Menu";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function setup(mobile: boolean, entries: MenuEntry[]) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("max-width") ? mobile : true, addEventListener() {}, removeEventListener() {},
  }));
  function Demo() {
    const [open, setOpen] = useState(false);
    return <>
      <button onClick={() => setOpen(true)}>账户</button><button>外侧</button>
      <Menu open={open} x={999} y={999} onClose={() => setOpen(false)} entries={entries} />
    </>;
  }
  render(<Demo />);
  const opener = screen.getByRole("button", { name: "账户" });
  opener.focus();
  fireEvent.click(opener);
  return { opener, menu: screen.getByRole("menu") };
}

it.each([false, true])("supports keyboard navigation, skips disabled items and restores focus (mobile=%s)", mobile => {
  const run = vi.fn();
  const disabled = vi.fn();
  const { opener, menu } = setup(mobile, [
    { heading: "账户" },
    { label: "切换观影档案", run },
    { label: "不可用", run: disabled, disabled: true },
    "divider",
    { label: "退出登录", run, danger: true },
  ]);
  const first = within(menu).getByRole("menuitem", { name: "切换观影档案" });
  const last = within(menu).getByRole("menuitem", { name: "退出登录" });
  expect(document.activeElement).toBe(menu);
  fireEvent.keyDown(menu, { key: "Tab" });
  expect(document.activeElement).toBe(first);
  fireEvent.keyDown(first, { key: "ArrowDown" });
  expect(document.activeElement).toBe(last);
  fireEvent.keyDown(last, { key: "Tab" });
  expect(document.activeElement).toBe(first);
  fireEvent.keyDown(first, { key: "Home" });
  expect(document.activeElement).toBe(first);
  fireEvent.keyDown(first, { key: "End" });
  expect(document.activeElement).toBe(last);
  fireEvent.keyDown(last, { key: "Escape" });
  expect(screen.queryByRole("menu")).toBeNull();
  expect(document.activeElement).toBe(opener);
  expect(run).not.toHaveBeenCalled();
  expect(disabled).not.toHaveBeenCalled();
});

it.each([false, true])("runs an action once with the opener ready to receive focus (mobile=%s)", mobile => {
  const run = vi.fn(() => document.activeElement);
  const { menu, opener } = setup(mobile, [{ label: "管理", run }]);
  fireEvent.click(within(menu).getByRole("menuitem", { name: "管理" }));
  expect(run).toHaveBeenCalledOnce();
  expect(run).toHaveReturnedWith(opener);
  expect(screen.queryByRole("menu")).toBeNull();
});

it("dismisses desktop menus on an outside pointer press", () => {
  setup(false, [{ label: "管理", run: vi.fn() }]);
  fireEvent.pointerDown(screen.getByRole("button", { name: "外侧" }));
  expect(screen.queryByRole("menu")).toBeNull();
});
