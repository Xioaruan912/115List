import { describe, expect, it } from "vitest";
import { checkRemovedNames, readTransferReceipt, transferSummary } from "./operationResults";

describe("transfer receipts", () => {
  it("distinguishes completed, queued, skipped, uncertain and unattempted without parsing messages", () => {
    const entries = [
      { name: "a", status: "completed" },
      { name: "b", status: "queued", task_id: "queue-1" },
      { name: "c", status: "skipped_conflict" },
      { name: "d", status: "uncertain" },
      { name: "e", status: "unattempted" },
    ];
    expect(readTransferReceipt({ message: "all done", receipt: { version: 1, items: entries } }, ["a", "b", "c", "d", "e"]))
      .toEqual({ kind: "receipt", items: entries, taskIds: ["queue-1"] });
  });

  it("reports a blocked fallback as source retained, not queued or completed, with a safe next step", () => {
    const items = [
      { name: "a", status: "copy_required" },
      { name: "b", status: "unattempted" },
    ];
    const result = readTransferReceipt({ receipt: { version: 1, items } }, ["a", "b"]);
    expect(result).toEqual({ kind: "receipt", items, taskIds: [] });
    const summary = transferSummary(result, 2);
    expect(summary).toContain("源文件已保留");
    expect(summary).toContain("手动复制并核对目标");
    expect(summary).not.toMatch(/已排队|已完成/);
  });

  it("can report legacy task IDs but not legacy completion or any per-item result", () => {
    expect(readTransferReceipt({ message: "Move operations completed immediately" }, ["a"]))
      .toEqual({ kind: "unknown", taskIds: [] });
    expect(readTransferReceipt({ tasks: [{ id: "legacy-1" }] }, ["a", "b"]))
      .toEqual({ kind: "unknown", taskIds: ["legacy-1"] });
  });

  it.each([
    { version: 2, items: [{ name: "a", status: "completed" }] },
    { version: 1, items: [{ name: "other", status: "completed" }] },
    { version: 1, items: [{ name: "a", status: "queued" }] },
    { version: 1, items: [{ name: "a", status: "copy_required", task_id: "unexpected" }] },
    { version: 1, items: [{ name: "a", status: "completed" }, { name: "a", status: "completed" }] },
  ])("does not trust an invalid or mismatched receipt", receipt => {
    expect(readTransferReceipt({ receipt }, ["a"])).toEqual({ kind: "unknown", taskIds: [] });
  });
});

describe("deletion directory checks", () => {
  it("reports what was present or absent, ignoring names from unlisted descendants", () => {
    expect(checkRemovedNames({ content: [{ name: "retained" }], total: 1 }, ["removed", "retained", "folder/nested"]))
      .toEqual({ absent: ["removed"], present: ["retained"], unchecked: ["folder/nested"] });
  });

  it.each([
    undefined, { content: null }, { content: null, total: 3 }, { content: [], total: 1 },
    { content: [{ size: 1 }], total: 1 },
  ])("does not infer deletion from an unavailable, invalid, or incomplete result", listing => {
    expect(checkRemovedNames(listing, ["keep"])).toEqual({ absent: [], present: [], unchecked: ["keep"] });
  });
});
