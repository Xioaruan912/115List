import { expect, it } from "vitest";
import { directoryCopyStatus } from "./directoryCopyStatus";

it("does not confuse legacy child dispatch with completion or change other task types", () => {
  const status = "src object is dir, added all copy tasks of objs";
  expect(directoryCopyStatus("copy", status, 2)?.kind).toBe("dispatched");
  expect(directoryCopyStatus("move", status, 2)).toBeNull();
  expect(directoryCopyStatus("copy", "uploaded a file", 2)).toBeNull();
});

it("shows counts, completion and partial failures from agreed exact directory task signals", () => {
  expect(directoryCopyStatus("copy", "copying directory (2 files completed)", 1)?.text).toContain("2 个文件");
  expect(directoryCopyStatus("copy", "directory copy completed", 1)?.kind).toBe("processing");
  expect(directoryCopyStatus("copy", "directory copy completed", 2)?.kind).toBe("complete");
  expect(directoryCopyStatus("copy", "directory copy stopped; the destination may be partial", 7)?.text).toContain("可能已有部分");
});
