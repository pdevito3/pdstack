import assert from "node:assert/strict";
import { test } from "node:test";

import { reflogWork } from "./worktree-audit.mjs";

test("reflogWork leaves out the copies that rebase steps made and keeps every other entry", () => {
  const output = [
    "a1\trebase (finish): returning to refs/heads/feat",
    "a1\trebase (pick): more",
    "a2\trebase (fixup): feat",
    "e1\tcommit (amend): feat, edited",
    "e0\trebase -i (edit): feat",
    "p1\tpull --rebase (pick): theirs",
    "c3\tcommit: fixup! feat",
    "c2\tcommit: more",
    "c1\tcommit: feat",
    "s0\trebase (start): checkout main",
    "c1\treset: moving to HEAD",
    "m0\tcheckout: moving from main to feat",
  ].join("\n");
  assert.deepEqual(reflogWork(output), ["e1", "c3", "c2", "c1", "m0"]);
});

test("reflogWork reads an empty reflog as no work", () => {
  assert.deepEqual(reflogWork(""), []);
});

test("reflogWork keeps every entry of a rebase that stopped partway", () => {
  const output = [
    "e2\trebase (edit): more",
    "e1\trebase (continue): feat",
    "s0\trebase (start): checkout main",
    "c1\tcommit: feat",
  ].join("\n");
  assert.deepEqual(reflogWork(output), ["e2", "e1", "s0", "c1"]);
});

test("reflogWork keeps the steps of a rebase that finished on a detached HEAD", () => {
  const output = [
    "c1\tcheckout: moving from d1 to feat",
    "d1\trebase (continue): feat",
    "s0\trebase (start): checkout main",
    "c1\tcommit: feat",
  ].join("\n");
  assert.deepEqual(reflogWork(output), ["c1", "d1", "s0"]);
});

test("reflogWork keeps the steps of a quit or aborted rebase", () => {
  const quit = [
    "c2\tcheckout: moving from e2 to feat",
    "e2\trebase (edit): more",
    "e1\trebase (continue): feat",
    "s0\trebase (start): checkout main",
  ].join("\n");
  assert.deepEqual(reflogWork(quit), ["c2", "e2", "e1", "s0"]);
  const aborted = [
    "c2\trebase (abort): returning to refs/heads/feat",
    "e1\trebase (continue): feat",
    "s0\trebase (start): checkout main",
  ].join("\n");
  assert.deepEqual(reflogWork(aborted), ["c2", "e1", "s0"]);
});

test("reflogWork leaves out the steps of a pull that rebased onto the branch, and keeps what came before", () => {
  const output = [
    "p2\tpull -q origin main (finish): returning to refs/heads/main",
    "p2\tpull -q origin main (pick): mine",
    "s1\tpull -q origin main (start): checkout s1",
    "p1\tpull (finish): returning to refs/heads/main",
    "p1\tpull (pick): mine",
    "s0\tpull (start): checkout s0",
    "c1\tcommit: mine",
  ].join("\n");
  assert.deepEqual(reflogWork(output), ["c1"]);
});

test("reflogWork keeps the steps of an older rebase when the start of the rebase that finished is not a step it reads", () => {
  const output = [
    "f2\trebase (finish): returning to refs/heads/feat",
    "f1\trebase (continue): feat",
    "s1\tsync (start): checkout main",
    "c1\tcheckout: moving from d1 to feat",
    "d1\trebase (continue): feat",
    "s0\trebase (start): checkout main",
  ].join("\n");
  assert.deepEqual(reflogWork(output), ["s1", "c1", "d1", "s0"]);
});

test("reflogWork leaves out the steps of a pull from a URL, of rebase -r, and of a commit made at a stop", () => {
  const output = [
    "p3\tpull -q file:///tmp/r main (finish): returning to refs/heads/feat",
    "p3\trebase: fast-forward",
    "p2\tpull -q file:///tmp/r main (merge): merge-m",
    "r1\tpull -q file:///tmp/r main (reset): 'branch-point'",
    "a1\tcommit (amend): mine, edited",
    "e1\tpull -q file:///tmp/r main (edit): mine",
    "s0\tpull -q file:///tmp/r main (start): checkout s0",
    "c1\tcommit: mine",
  ].join("\n");
  assert.deepEqual(reflogWork(output), ["a1", "c1"]);
});
