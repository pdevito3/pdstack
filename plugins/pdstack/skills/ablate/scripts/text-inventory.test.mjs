import assert from "node:assert/strict";
import { test } from "node:test";
import { inventory, isAgentText } from "./text-inventory.mjs";

const use = (name, input) => JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name, input }] } });

test("agent-facing text is listed, code and the changelog are not", () => {
  for (const path of ["AGENTS.md", "pkg/CLAUDE.md", ".cursor/rules/api.mdc", ".claude/skills/x/SKILL.md", "docs/adr/0001.md", "README.md"]) {
    assert.ok(isAgentText(path), path);
  }
  for (const path of ["CHANGELOG.md", "src/index.ts", "src/notes.md"]) assert.ok(!isAgentText(path), path);
});

test("a read, a shell command, or a skill load counts as an open, once per transcript", () => {
  const files = [
    { path: "AGENTS.md", bytes: 10 },
    { path: "docs/arch.md", bytes: 20 },
    { path: ".claude/skills/deploy/SKILL.md", bytes: 30 },
    { path: "docs/never.md", bytes: 40 },
  ];
  const first = [use("Read", { file_path: "/tmp/clone-a/AGENTS.md" }), use("Read", { file_path: "/tmp/clone-a/AGENTS.md" }), use("Bash", { command: "sed -n 1,40p docs/arch.md" })].join("\n");
  const second = [use("Skill", { skill: "deploy" }), "not json"].join("\n");
  assert.deepEqual(inventory(files, [first, second]), [
    { path: "AGENTS.md", bytes: 10, opened: 1 },
    { path: "docs/arch.md", bytes: 20, opened: 1 },
    { path: ".claude/skills/deploy/SKILL.md", bytes: 30, opened: 1 },
    { path: "docs/never.md", bytes: 40, opened: 0 },
  ]);
});

test("a read of a different file with the same name does not count", () => {
  const files = [{ path: "AGENTS.md", bytes: 10 }];
  assert.deepEqual(inventory(files, [use("Read", { file_path: "/tmp/clone/NOT-AGENTS.md" })]), [{ path: "AGENTS.md", bytes: 10, opened: 0 }]);
});
