import { expect, it } from "vitest";
import { matchingTransferTasks, makeTransferTaskLink, transferTaskLookupState } from "./transferTaskLink";

it("targets by exact type and ID, never by matching file names", () => {
  const link = makeTransferTaskLink("copy", ["requested", "requested", "", "  "])!;
  expect(link).toEqual({ type: "copy", ids: ["requested"] });
  expect(matchingTransferTasks(link, [
    { type: "upload", rows: [{ task: { id: "requested", name: "same-name" } }] },
    { type: "copy", rows: [
      { task: { id: "unrelated", name: "same-name" } },
      { task: { id: "requested", name: "same-name" } },
      { task: { id: "Requested", name: "same-name" } },
    ] },
  ])).toEqual([{ task: { id: "requested", name: "same-name" } }]);
  expect(makeTransferTaskLink("move", [])).toBeNull();
});

it("does not say a lookup is missing or cleared until both task reads were verified", () => {
  expect(transferTaskLookupState({ pending: true, failed: false }, 0, 2)).toEqual("loading");
  expect(transferTaskLookupState({ pending: true, failed: true }, 0, 2)).toEqual("failed");
  expect(transferTaskLookupState({ pending: false, failed: false }, 0, 2)).toEqual("missing");
  expect(transferTaskLookupState({ pending: false, failed: false }, 1, 2)).toEqual("partial");
  expect(transferTaskLookupState({ pending: false, failed: false }, 2, 2)).toEqual("matched");
});
