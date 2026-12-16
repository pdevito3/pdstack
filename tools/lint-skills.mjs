#!/usr/bin/env node
// Lints skill frontmatter, pdstack: references, forge commands in prose, and the manifest versions.
// Usage: node tools/lint-skills.mjs
import { resolve } from "node:path";
import { checkVersions, lintForgeProse, lintSkills } from "./lib/skills.mjs";

const repoRoot = resolve(import.meta.dirname, "..");
const errors = [...lintSkills(repoRoot), ...lintForgeProse(repoRoot), ...checkVersions(repoRoot)];
for (const error of errors) console.error(`lint: ${error}`);
if (errors.length) {
  console.error(`lint: ${errors.length} error(s)`);
  process.exit(1);
}
console.log("lint: ok");
