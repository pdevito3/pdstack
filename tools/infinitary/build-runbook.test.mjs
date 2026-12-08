import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";

const repoRoot = resolve(import.meta.dirname, "../..");

test("the repo builds its Infinitary runbook with no refusal", () => {
  execFileSync(process.execPath, [join(repoRoot, "tools/infinitary/build-runbook.mjs")], { cwd: repoRoot, stdio: "pipe" });
  const manifest = JSON.parse(readFileSync(join(repoRoot, "dist/infinitary/pdstack/runbook.json"), "utf8"));
  const plugin = JSON.parse(readFileSync(join(repoRoot, "plugins/pdstack/.claude-plugin/plugin.json"), "utf8"));
  assert.equal(manifest.id, "pdstack");
  assert.equal(manifest.version, plugin.version);
  assert.equal(manifest.replaces, undefined);
});
