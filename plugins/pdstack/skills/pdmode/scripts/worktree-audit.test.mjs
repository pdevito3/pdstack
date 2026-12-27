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
