import { afterEach, expect, it } from "vitest";
import type { FsList, Obj } from "./types";
import { clearReceipts, newReceipt, receiptText, recentReceipts, visibleShareNames, writeReceipt } from "./shareReceipts";

afterEach(() => localStorage.clear());
const source = ["A", "B", "C"].map(name => ({ id: name, name, is_dir: false, size: 1 }));
const list = { content: [{ name: "A", is_dir: false }, { name: "A", is_dir: false }, { name: "B", is_dir: true }] as Obj[] } as FsList;

it("counts only distinct same-name and same-kind entries reported by both the source snapshot and authorized listing", () => {
  expect(visibleShareNames({ saved: 3, names: ["A", "A", "B", "extra"] }, source, list)).toBe(1);
  expect(visibleShareNames({ saved: 3, names: ["C"] }, source, list)).toBe(0);
  expect(visibleShareNames({ saved: 3, names: ["A"], made: "A" }, source, list)).toBeNull();
  expect(visibleShareNames({ saved: 3 }, source, list)).toBeNull();
});

it("stores separate, bounded records without re-creating a cleared or expired receipt from a late response", () => {
  const first = { ...newReceipt("/one", 2), at: 1 };
  writeReceipt("owner", first, true);
  writeReceipt("other", first, true);
  for (let n = 2; n <= 13; n++) writeReceipt("owner", { ...newReceipt("/more", 1), at: n }, true);
  expect(recentReceipts("owner").map(r => r.at)).toEqual(Array.from({length:12}, (_,i) => 13-i));
  expect(writeReceipt("owner", { ...first, state:"accepted" })).toBe(false);
  expect(clearReceipts("owner")).toBe(true);
  expect(recentReceipts("owner")).toEqual([]);
  expect(recentReceipts("other")).toEqual([first]);
  expect(writeReceipt(null, first, true)).toBe(false);
});

it("does not serialize surplus fields or elevate a submitted count to confirmed delivery", () => {
  const record = { ...newReceipt("/dest", 3), source: "EXCLUDED-SOURCE", credentials: "EXCLUDED-TOKEN" };
  writeReceipt("owner", record, true);
  const raw = localStorage.getItem(localStorage.key(0)!)!;
  expect(raw).not.toContain("EXCLUDED");
  expect(receiptText({ ...record, state: "accepted", visible: 3 }).detail).toContain("不能据此认定是本次新增");
  expect(receiptText({ ...record, state: "accepted", wrapped: true }).detail).toContain("文件夹里的内容尚未核实");
  expect(receiptText({ ...record, state: "rejected" }).title).toBe("请求未受理");
});
