import assert from "node:assert/strict";
import { test } from "node:test";
import { encode, isErrorOutput, renderError, truncate } from "./output.mjs";

test("encode writes nested objects as indented key lines", () => {
  assert.equal(encode({ pr: { number: 7, head: { ref: "feat/x" } } }), "pr:\n  number: 7\n  head:\n    ref: feat/x");
});

test("encode writes rows with the same flat fields as one table", () => {
  const rows = [
    { number: 1, title: "Fix login" },
    { number: 2, title: "Add a, b" },
  ];
  assert.equal(encode({ prs: rows }), 'prs[2]{number,title}:\n  1,Fix login\n  2,"Add a, b"');
});

test("encode writes primitive arrays inline, and an empty array as a zero count", () => {
  assert.equal(encode({ labels: ["bug", "p1"], none: [] }), "labels[2]: bug,p1\nnone[0]:");
});

test("encode quotes strings a reader would misparse unquoted", () => {
  const cases = { colon: "a: b", number: "42", bool: "true", dash: "-x", hash: "#1", space: " x", newline: "a\nb", empty: "" };
  assert.equal(
    encode(cases),
    ['colon: "a: b"', 'number: "42"', 'bool: "true"', 'dash: "-x"', 'hash: "#1"', 'space: " x"', 'newline: "a\\nb"', 'empty: ""'].join("\n"),
  );
});

test("encode keeps numbers, booleans, and null unquoted, and drops undefined", () => {
  assert.equal(encode({ n: 3, b: false, z: null, gone: undefined }), "n: 3\nb: false\nz: null");
});

test("encode refuses rows whose fields differ", () => {
  assert.throws(() => encode({ rows: [{ a: 1 }, { b: 2 }] }), /same flat fields/);
});

test("truncate keeps short text and marks cut text with its full size", () => {
  assert.equal(truncate("short", 10), "short");
  assert.equal(truncate("abcdefghij", 4), "abcd... (truncated, 10 chars total, use --full)");
});

test("renderError prints error, code, and help lines", () => {
  const error = Object.assign(new Error("gh is not signed in"), { code: "AUTH", hints: ["Run gh auth login"] });
  assert.equal(renderError(error), 'error: gh is not signed in\ncode: AUTH\nhelp[1]:\n  Run gh auth login');
});

test("renderError with json prints error, code, and help as one JSON object", () => {
  const error = Object.assign(new Error("gh is not signed in"), { code: "AUTH", hints: ["Run gh auth login"] });
  assert.deepEqual(JSON.parse(renderError(error, { json: true })), { error: "gh is not signed in", code: "AUTH", help: ["Run gh auth login"] });
});

test("isErrorOutput matches what renderError prints in both forms, and not a successful verb's output", async () => {
  const { ForgeError } = await import("./core.mjs");
  const moved = new ForgeError("HEAD_MOVED", "the head moved", ["forge pr view 5"]);
  assert.ok(isErrorOutput(renderError(moved)));
  assert.ok(isErrorOutput(renderError(moved, { json: true })));
  assert.ok(isErrorOutput(`merged earlier\n${renderError(new ForgeError("AUTH", "gh is not signed in"))}`));
  assert.ok(!isErrorOutput("merge:\n  number: 5\n  status: merged"));
  assert.ok(!isErrorOutput(JSON.stringify({ number: 5, status: "merged" }, null, 2)));
});
