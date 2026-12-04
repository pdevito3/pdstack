import assert from "node:assert/strict";
import { test } from "node:test";
import { inventory, isAgentText } from "./text-inventory.mjs";

const use = (name, input) => JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name, input }] } });

test("agent-facing text is listed, code and the changelog are not", () => {
  for (const path of ["AGENTS.md", "pkg/CLAUDE.md", ".cursor/rules/api.mdc", ".windsurfrules", ".github/instructions/api.instructions.md", ".claude/skills/x/SKILL.md", "docs/adr/0001.md", "README.md"]) {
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
    { path: "AGENTS.md", bytes: 10, opened: "1/2" },
    { path: "docs/arch.md", bytes: 20, opened: "1/2" },
    { path: ".claude/skills/deploy/SKILL.md", bytes: 30, opened: "1/2" },
    { path: "docs/never.md", bytes: 40, opened: "0/2" },
  ]);
});

test("a read or a command that names a different file with the same ending does not count", () => {
  const files = [{ path: "AGENTS.md", bytes: 10 }, { path: "docs/a.md", bytes: 10 }];
  const jsonl = [use("Read", { file_path: "/tmp/clone/NOT-AGENTS.md" }), use("Bash", { command: "cat myAGENTS.md olddocs/a.md" })].join("\n");
  assert.deepEqual(inventory(files, [jsonl]), [
    { path: "AGENTS.md", bytes: 10, opened: "0/1" },
    { path: "docs/a.md", bytes: 10, opened: "0/1" },
  ]);
});

test("auto-loaded files are always loaded, and a nested CLAUDE.md loads when the agent works in its folder", () => {
  const files = [
    { path: "CLAUDE.md", bytes: 10, text: "See @AGENTS.md first." },
    { path: "AGENTS.md", bytes: 10, text: "" },
    { path: ".claude/rules/style.md", bytes: 10, text: "Use tabs." },
    { path: ".claude/rules/api.md", bytes: 10, text: "---\npaths: src/api/**\n---\nUse zod." },
    { path: "api/CLAUDE.md", bytes: 10, text: "" },
    { path: "web/CLAUDE.md", bytes: 10, text: "" },
  ];
  assert.deepEqual(
    inventory(files, [use("Read", { file_path: "/tmp/clone/api/handler.ts" })]).map(({ path, opened }) => [path, opened]),
    [
      ["CLAUDE.md", "always"],
      ["AGENTS.md", "always"],
      [".claude/rules/style.md", "always"],
      [".claude/rules/api.md", "0/1"],
      ["api/CLAUDE.md", "1/1"],
      ["web/CLAUDE.md", "0/1"],
    ],
  );
});
