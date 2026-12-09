import { describe, expect, it } from "vitest";
import { missingChunks } from "./upload";

describe("missingChunks", () => {
  it("lists every chunk for a fresh session", () => {
    expect(missingChunks({ total_chunks: 4, received: [] })).toEqual([0, 1, 2, 3]);
  });
  it("skips received ranges, inclusive on both ends", () => {
    expect(missingChunks({ total_chunks: 8, received: [[0, 2], [5, 5]] })).toEqual([3, 4, 6, 7]);
  });
  it("ignores ranges past the end", () => {
    expect(missingChunks({ total_chunks: 3, received: [[1, 9]] })).toEqual([0]);
  });
});
import { uploadReceipt } from "./upload";

it("only marks a synchronous upload or a confirmed task as complete", () => {
  expect(uploadReceipt("direct", null)).toEqual({ kind: "accepted" });
  expect(uploadReceipt("staged", { upload_id: "id", received_bytes: 42 })).toEqual({ kind: "accepted" });
  expect(uploadReceipt("multipart", { state: "completed" })).toEqual({ kind: "complete" });
  expect(uploadReceipt("direct", { state: "completed" })).toEqual({ kind: "accepted" });
  expect(uploadReceipt("direct", { task: { id: "direct-id", state: 0 } })).toEqual({ kind: "task", task: { id: "direct-id", state: 0 } });
  expect(uploadReceipt("staged", { task: { id: "stage-id", state: 2 } })).toEqual({ kind: "task", task: { id: "stage-id", state: 2 } });
});
