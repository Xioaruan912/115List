import { expect, it } from "vitest";
import { checkTransferContent, contentCheckNames, contentCheckPaths } from "./transferContentCheck";

const sha1a = "a".repeat(40), sha1b = "b".repeat(40);
const sha256 = "ab".repeat(32), md5 = "b".repeat(32);
const name = "fixture.pdf";
const file = (hash_info: unknown, size = 3) => ({ name, size, is_dir: false, hash_info });
const check = (source: unknown, target: unknown) => checkTransferContent(name, source, target);

it("requires equal sizes and at least one identical known checksum (legacy and current encodings)", () => {
  expect(check(file({ "SHA-1": sha1a.toUpperCase() }), { ...file(undefined), hashinfo: JSON.stringify({ sha1: sha1a }) }))
    .toMatchObject({ kind: "matching", algorithms: ["SHA-1"] });
  expect(check(file({ md5 }), file({ MD5: md5.toUpperCase() }))).toMatchObject({ kind: "matching", algorithms: ["MD5"] });
  expect(check(file({ sha256 }), file({ sha256 }, 8))).toMatchObject({ kind: "different", reason: "size" });
  expect(check(file({ sha1: sha1a, sha256 }), file({ sha1: sha1b, sha256 })))
    .toMatchObject({ kind: "different", reason: "hash" });
});

it("does not turn equal sizes, multipart ETags, invalid or disjoint digests into equality", () => {
  for (const [source, target] of [
    [file({}), file({})],
    [file({ etag: md5 + "-2" }), file({ etag: md5 + "-2" })],
    [file({ MD5: md5 + "-2" }), file({ MD5: md5 + "-2" })],
    [file({ sha1: "x".repeat(40) }), file({ sha1: "x".repeat(40) })],
    [file({ sha1: sha1a }), file({ md5 })],
    [{ ...file({ md5 }), provider: "123 Open" }, file({ md5 })],
    [{ ...file({ sha1: sha1a }), hashinfo: JSON.stringify({ sha1: sha1b }) }, file({ sha1: sha1a })],
  ]) expect(check(source, target)).toMatchObject({ kind: "unknown", reason: "hash" });
});

it("declines directories, misidentified responses, invalid sizes and failed reads", () => {
  const good = file({ sha1: sha1a });
  expect(check({ ...good, is_dir: true }, good)).toMatchObject({ kind: "unknown", reason: "directory" });
  expect(check({ ...good, name: "other.pdf" }, good)).toMatchObject({ kind: "unknown", reason: "metadata" });
  expect(check(file({ sha1: sha1a }, NaN), good)).toMatchObject({ kind: "unknown", reason: "metadata" });
  expect(check(null, good)).toMatchObject({ kind: "unknown", reason: "read" });
});

it("offers only completed/skipped copy items with the same simple name the server uses", () => {
  expect(contentCheckNames([
    { name, status: "completed" }, { name: "skip.pdf", status: "skipped_conflict" }, { name, status: "completed" },
    { name: "elsewhere.pdf", status: "queued", task_id: "x" }, { name: "../outside", status: "completed" },
    { name: "sub/file.pdf", status: "completed" }, { name: ".", status: "completed" },
  ])).toEqual([name, "skip.pdf"]);
  expect(contentCheckPaths("/source", "/target", name)).toEqual({ source: "/source/fixture.pdf", target: "/target/fixture.pdf" });
  expect(contentCheckPaths("/source", "/target", "nested/file")).toBeNull();
});
