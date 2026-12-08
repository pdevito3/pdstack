#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { GIT_ENV } from "../lib/provenance.mjs";

const BRANCH = "infinitary-runbook";

function isNewer(version, than) {
  const [a, b] = [version, than].map((v) => v.split(".").map(Number));
  const i = a.findIndex((part, index) => part !== b[index]);
  return i !== -1 && a[i] > b[i];
}

function planPublish({ release, built, head }) {
  if (built.version !== release) return { refusal: `the built runbook is version ${built.version}, not the release ${release}` };
  if (!head) return { parents: [] };
  if (head.tree === built.tree) return { unchanged: true };
  if (!isNewer(release, head.version)) return { refusal: `${BRANCH} already holds version ${head.version}, and ${release} is not newer` };
  return { parents: [head.commit] };
}

const { values } = parseArgs({
  options: {
    version: { type: "string" },
    dir: { type: "string", default: "dist/infinitary/pdstack" },
    remote: { type: "string", default: "origin" },
  },
});
if (!/^\d+\.\d+\.\d+$/.test(values.version ?? "")) {
  console.error("usage: publish-runbook.mjs --version <x.y.z> [--dir <runbook folder>] [--remote <remote>]");
  process.exit(2);
}
const dir = resolve(values.dir);
const git = (args, { input, env } = {}) =>
  execFileSync("git", args, { input, encoding: "utf8", env: { ...GIT_ENV, ...env } }).trim();

const files = readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => join(entry.parentPath, entry.name));
const blobs = git(["hash-object", "-w", "--no-filters", "--stdin-paths"], { input: files.join("\n") }).split("\n");
const indexDir = mkdtempSync(join(tmpdir(), "publish-runbook-"));
let tree;
try {
  const env = { GIT_INDEX_FILE: join(indexDir, "index") };
  const entries = files.map((file, i) => `100644 blob ${blobs[i]}\t${relative(dir, file).split(sep).join("/")}`);
  git(["update-index", "--add", "--index-info"], { input: entries.join("\n"), env });
  tree = git(["write-tree"], { env });
} finally {
  rmSync(indexDir, { recursive: true, force: true });
}
const built = { tree, version: JSON.parse(readFileSync(join(dir, "runbook.json"), "utf8")).version };

let head = null;
if (git(["ls-remote", "--heads", values.remote, `refs/heads/${BRANCH}`])) {
  git(["fetch", "--quiet", "--no-tags", values.remote, `refs/heads/${BRANCH}`]);
  const commit = git(["rev-parse", "FETCH_HEAD^{commit}"]);
  head = {
    commit,
    tree: git(["rev-parse", `${commit}^{tree}`]),
    version: JSON.parse(git(["show", `${commit}:runbook.json`])).version,
  };
}

const plan = planPublish({ release: values.version, built, head });
if (plan.refusal) {
  console.error(`runbook: ${plan.refusal}, nothing pushed`);
  process.exit(1);
}
if (plan.unchanged) {
  console.log(`runbook: ${BRANCH} already holds version ${values.version}, nothing to push`);
  process.exit(0);
}
const source = git(["rev-parse", "HEAD"]);
const commit = git([
  "commit-tree", tree,
  ...plan.parents.flatMap((parent) => ["-p", parent]),
  "-m", `pdstack ${values.version}`,
  "-m", `Built from ${source}.`,
]);
git(["push", "--quiet", values.remote, `${commit}:refs/heads/${BRANCH}`]);
console.log(`runbook: pushed version ${values.version} to ${BRANCH} as ${commit}`);
