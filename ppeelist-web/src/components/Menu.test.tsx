import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { Menu, type MenuEntry } from "./Menu";
import { Select } from "./Select";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function setup(mobile: boolean, entries: MenuEntry[], reducedMotion = true) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("max-width") ? mobile : query.includes("reduced-motion") ? reducedMotion : false,
    addEventListener() {},
    removeEventListener() {},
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

it("restores focus synchronously even while animated exit keeps the menu DOM mounted", () => {
  const { opener, menu } = setup(false, [{ label: "切换观影档案", run: vi.fn() }], false);
  fireEvent.keyDown(menu, { key: "Escape" });
  expect(screen.queryByRole("menu")).toBeNull();
  expect(document.activeElement).toBe(opener);
});

it("toggles Select closed on second click, opens on ArrowDown, flips above bottom triggers, and scrolls to active option", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  Object.defineProperty(document.documentElement, "clientWidth", { configurable: true, value: 1280 });
  Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, value: 600 });

  function SelectDemo() {
    const [val, setVal] = useState("ep12");
    const opts = Array.from({ length: 16 }, (_, i) => ({ value: `ep${i + 1}`, label: `第 ${i + 1} 集` }));
    return <Select label="选择集数" heading="本季选集" value={val} onChange={setVal} options={opts} />;
  }
  render(<SelectDemo />);
  const trigger = screen.getByRole("button", { name: "选择集数" });
  vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue({
    top: 520, bottom: 560, left: 200, right: 380, width: 180, height: 40, x: 200, y: 520, toJSON: () => ({}),
  });

  trigger.focus();
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  const menu = screen.getByRole("menu");
  expect(trigger.getAttribute("aria-expanded")).toBe("true");

  // Second click on the trigger closes cleanly instead of reopening
  fireEvent.pointerDown(trigger);
  fireEvent.click(trigger);
  expect(screen.queryByRole("menu")).toBeNull();
  expect(trigger.getAttribute("aria-expanded")).toBe("false");

  // Reopen with non-zero menu dimensions to verify upward flip and active scroll centering
  const origOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
  const origOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth");
  const origScrollHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight");
  const origClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
  const origOffsetTop = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetTop");
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get() { return this.getAttribute("role") === "menu" ? 240 : 36; } });
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, get() { return 200; } });
  Object.defineProperty(HTMLElement.prototype, "scrollHeight", { configurable: true, get() { return this.getAttribute("role") === "menu" ? 600 : 36; } });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get() { return this.getAttribute("role") === "menu" ? 240 : 36; } });
  Object.defineProperty(HTMLElement.prototype, "offsetTop", { configurable: true, get() { return this.getAttribute("data-active-item") === "true" ? 420 : 0; } });
  try {
    fireEvent.click(trigger);
    const flipped = screen.getByRole("menu");
    expect(parseFloat(flipped.style.top)).toBeLessThanOrEqual(520 - 6 - 240);
    expect(flipped.style.transformOrigin).toContain("100%");
    expect(flipped.scrollTop).toBeGreaterThan(200);
  } finally {
    if (origOffsetHeight) Object.defineProperty(HTMLElement.prototype, "offsetHeight", origOffsetHeight);
    else delete (HTMLElement.prototype as { offsetHeight?: number }).offsetHeight;
    if (origOffsetWidth) Object.defineProperty(HTMLElement.prototype, "offsetWidth", origOffsetWidth);
    else delete (HTMLElement.prototype as { offsetWidth?: number }).offsetWidth;
    if (origScrollHeight) Object.defineProperty(HTMLElement.prototype, "scrollHeight", origScrollHeight);
    else delete (HTMLElement.prototype as { scrollHeight?: number }).scrollHeight;
    if (origClientHeight) Object.defineProperty(HTMLElement.prototype, "clientHeight", origClientHeight);
    else delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
    if (origOffsetTop) Object.defineProperty(HTMLElement.prototype, "offsetTop", origOffsetTop);
    else delete (HTMLElement.prototype as { offsetTop?: number }).offsetTop;
  }
  void menu;
});
