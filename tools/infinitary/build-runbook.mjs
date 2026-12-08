#!/usr/bin/env node
// Builds the pdstack Infinitary runbook from the tracked files into dist/infinitary/pdstack/.
// Usage: node tools/infinitary/build-runbook.mjs
import { execFileSync } from "node:child_process";
import { lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { GIT_ENV } from "../lib/provenance.mjs";
import { planRunbook } from "./plan-runbook.mjs";

const repoRoot = resolve(import.meta.dirname, "../..");
const outDir = join(repoRoot, "dist/infinitary/pdstack");
const readJson = (path) => JSON.parse(readFileSync(join(repoRoot, path), "utf8"));

const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: repoRoot, env: GIT_ENV, encoding: "utf8" }).split("\0").filter(Boolean);
const files = tracked.flatMap((path) => {
  const stat = lstatSync(join(repoRoot, path), { throwIfNoEntry: false });
  if (!stat) return [];
  return [stat.isSymbolicLink() ? { path, kind: "symlink" } : { path, kind: "file", bytes: readFileSync(join(repoRoot, path)) }];
});

const result = planRunbook({
  files,
  config: readJson("adapters/infinitary/runbook.config.json"),
  version: readJson("plugins/pdstack/.claude-plugin/plugin.json").version,
});
if (result.refusals) {
  for (const refusal of result.refusals) console.error(`runbook: ${refusal}`);
  console.error(`runbook: ${result.refusals.length} refusal(s), nothing written`);
  process.exit(1);
}

rmSync(outDir, { recursive: true, force: true });
for (const [path, bytes] of result.files) {
  mkdirSync(dirname(join(outDir, path)), { recursive: true });
  writeFileSync(join(outDir, path), bytes);
}
console.log(`runbook: ${result.files.size} files in ${relative(repoRoot, outDir)}`);
