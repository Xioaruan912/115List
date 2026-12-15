import { beforeEach, expect, it } from "vitest";
import { clearReceiptHistory, MAX_RECEIPTS, RECEIPT_TTL_MS, RECEIPT_STORAGE_KEY, receiptScopeKey, readReceiptHistory, saveTransferReceipt } from "./transferReceiptHistory";

beforeEach(() => sessionStorage.clear());
const actorA = receiptScopeKey("account-a/profile-private/path", "/deployment");
const actorB = receiptScopeKey("account-b/profile-private/path", "/deployment");
const start = 1797000000000;

it("persists only summary counts, never names, task IDs, paths, error text, or raw scope", () => {
  saveTransferReceipt(actorA, "copy", 2, { kind: "receipt", items: [
    { name: "private-file", status: "skipped_conflict" },
    { name: "/secret/path", status: "queued", task_id: "private-task" },
  ], taskIds: ["private-task"] }, start);
  saveTransferReceipt(actorA, "move", 1, { kind: "rejected", taskIds: [], reason: "secret error and access code" }, start + 1);
  const persisted = sessionStorage.getItem(RECEIPT_STORAGE_KEY)!;
  expect(persisted).not.toMatch(/private-file|private-task|secret|profile-private|account-a|deployment/);
  expect(readReceiptHistory(actorA, start + 50)).toMatchObject([
    { mode: "move", outcome: "rejected", total: 1 },
    { mode: "copy", outcome: "receipt", total: 2, counts: { queued: 1, skipped_conflict: 1 } },
  ]);
  expect(readReceiptHistory(actorB, start + 50)).toEqual([]);
});

it("drops expired and excess receipts and ignores transient stale responses", () => {
  saveTransferReceipt(actorA, "copy", 1, { kind: "stale", taskIds: [] }, start);
  expect(readReceiptHistory(actorA, start)).toEqual([]);
  for (let i = 0; i < MAX_RECEIPTS + 3; i++) saveTransferReceipt(actorA, "copy", 1, { kind: "unknown", taskIds: [] }, start + i);
  expect(readReceiptHistory(actorA, start + 24)).toHaveLength(MAX_RECEIPTS);
  expect(readReceiptHistory(actorA, start + RECEIPT_TTL_MS + MAX_RECEIPTS + 4)).toEqual([]);
  expect(sessionStorage.getItem(RECEIPT_STORAGE_KEY)).toBeNull();
});

it("clears only the active digest's records", () => {
  saveTransferReceipt(actorA, "copy", 1, { kind: "unknown", taskIds: [] }, start);
  saveTransferReceipt(actorB, "move", 1, { kind: "unknown", taskIds: [] }, start + 1);
  clearReceiptHistory(actorA, start + 2);
  expect(readReceiptHistory(actorA, start + 2)).toEqual([]);
  expect(readReceiptHistory(actorB, start + 2)).toHaveLength(1);
});
