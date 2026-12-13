#!/usr/bin/env node
// Uploads PR evidence to the `refs/pr-evidence/main` ref of `origin` and prints the Markdown that embeds each file.
// Clones, the default fetch, and push-triggered CI do not see that ref.
// Usage: node pr-evidence.mjs [--key <folder>] <file>...
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export const REF = "refs/pr-evidence/main";
const IMAGES = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"]);
const GITHUB_LIMIT = 100 * 1024 * 1024;
const ATTEMPTS = 5;

export function repoFromRemote(url) {
  const match = /github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(url);
  if (!match) throw new Error(`origin is not a GitHub repository: ${url.replace(/\/\/[^@/]*@/, "//")}`);
  return `${match[1]}/${match[2]}`;
}

export function evidencePaths(key, files) {
  const folder = key.replaceAll("\\", "/").replace(/^\/+|\/+$/g, "");
  if (!folder) throw new Error("the evidence folder is empty; pass --key <folder>");
  const paths = files.map((file) => `${folder}/${basename(file)}`);
  const seen = new Set();
  for (const path of paths) {
    if (seen.has(path)) throw new Error(`two files share the name ${basename(path)}; rename one`);
    seen.add(path);
  }
  return paths;
}

export function markdownFor(repo, commit, path) {
  const name = basename(path);
  const url = `https://github.com/${repo}/blob/${commit}/${path.split("/").map((part) => encodeURIComponent(part).replaceAll("(", "%28").replaceAll(")", "%29")).join("/")}?raw=true`;
  const label = name.replace(/[[\]\\]/g, "\\$&");
  return IMAGES.has(extname(name).toLowerCase()) ? `![${label}](${url})` : `[${label}](${url})`;
}

export function lostRace(stderr) {
  return /\[rejected\]|non-fast-forward|fetch first|cannot lock ref|failed to update ref/.test(stderr);
}

function git(args, env) {
  return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...env } }).trim();
}

function remoteTip() {
  const line = git(["ls-remote", "origin", REF]);
  if (!line) return null;
  const sha = line.split(/\s/)[0];
  git(["fetch", "--quiet", "--no-tags", "origin", sha]);
  return sha;
}

function commitEvidence(files, paths) {
  const scratch = mkdtempSync(join(tmpdir(), "pr-evidence-"));
  try {
    const env = { GIT_INDEX_FILE: join(scratch, "index") };
    for (let attempt = 1; ; attempt++) {
      const parent = remoteTip();
      git(parent ? ["read-tree", parent] : ["read-tree", "--empty"], env);
      files.forEach((file, i) => git(["update-index", "--add", "--cacheinfo", `100644,${git(["hash-object", "-w", "--no-filters", file])},${paths[i]}`], env));
      const tree = git(["write-tree"], env);
      if (parent && git(["rev-parse", `${parent}^{tree}`]) === tree) return parent;
      const commit = git(["commit-tree", tree, ...(parent ? ["-p", parent] : []), "-m", `evidence: ${paths.join(", ")}`]);
      try {
        git(["push", "--quiet", "origin", `${commit}:${REF}`]);
        return commit;
      } catch (error) {
        const stderr = String(error.stderr ?? "");
        if (!lostRace(stderr) || attempt === ATTEMPTS) throw new Error(`push to ${REF} failed:\n${stderr.trim()}`);
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200 + Math.random() * 800);
      }
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function main() {
  const { values, positionals: files } = parseArgs({ allowPositionals: true, options: { key: { type: "string" } } });
  if (!files.length) throw new Error("usage: pr-evidence.mjs [--key <folder>] <file>...");
  for (const file of files) {
    if (!existsSync(file)) throw new Error(`no such file: ${file}`);
    if (statSync(file).size > GITHUB_LIMIT) throw new Error(`${file} is over GitHub's 100 MB file limit; shorten or compress it`);
  }
  const repo = repoFromRemote(git(["remote", "get-url", "origin"]));
  const paths = evidencePaths(values.key ?? git(["branch", "--show-current"]), files);
  const commit = commitEvidence(files, paths);
  for (const path of paths) console.log(markdownFor(repo, commit, path));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  try {
    main();
  } catch (error) {
    console.error(`pr-evidence: ${error.message}`);
    process.exit(1);
  }
}
