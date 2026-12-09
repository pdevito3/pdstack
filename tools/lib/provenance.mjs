import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

export const SOURCES = ["cursor/plugins", "michael-denyer/pstack-claude", "mattpocock/skills", "humanlayer/skills"];
export const STATUSES = ["verbatim", "renamed", "modified"];
export const PLUGIN_ROOT = "plugins/pdstack";
export const PSTACK_CLAUDE_ROOT = "plugins/pstack";

// A git hook or `rebase -x` in a worktree exports some of these, and they would point every call at that repo.
const REPO_LOCATION = [
  "GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE", "GIT_PREFIX", "GIT_IMPLICIT_WORK_TREE",
  "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_GRAFT_FILE", "GIT_SHALLOW_FILE",
];
export const GIT_ENV = Object.fromEntries(Object.entries(process.env).filter(([name]) => !REPO_LOCATION.includes(name)));

export function loadProvenance(repoRoot) {
  return JSON.parse(readFileSync(join(repoRoot, "provenance.json"), "utf8"));
}

export function applyRenames(text, renames) {
  let out = text;
  for (const [from, to] of renames) out = out.split(from).join(to);
  return out;
}

export function hideSkill(text) {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!match) throw new Error("hide: no frontmatter");
  if (/^user-invocable:/m.test(match[1])) return text;
  return `---\n${match[1]}\nuser-invocable: false\n---\n${text.slice(match[0].length)}`;
}

export function applyDrops(text, drops) {
  let out = text;
  for (const drop of drops) out = out.split(drop).join("");
  return out;
}

// The local text a pin expects, from the upstream text.
export function expectedText(upstream, pin, renames, drops = []) {
  if (pin.status === "verbatim") return upstream;
  let text = applyDrops(applyRenames(upstream.toString("utf8"), renames), drops);
  if (pin.hide) text = hideSkill(text);
  return Buffer.from(text, "utf8");
}

// The pstack-claude path that a local plugin path is copied from, before renames.
export function upstreamPathFor(localPath, renames) {
  if (!localPath.startsWith(`${PLUGIN_ROOT}/`)) return null;
  let rel = localPath.slice(PLUGIN_ROOT.length + 1);
  for (const [from, to] of [...renames].reverse()) rel = rel.split(to).join(from);
  return `${PSTACK_CLAUDE_ROOT}/${rel}`;
}

export function validatePins(provenance) {
  const errors = [];
  const { pins = {}, renames, drops = [], feeds } = provenance;
  if (!Array.isArray(renames)) errors.push("renames: must be an array of [from, to] pairs");
  if (!Array.isArray(drops) || drops.some((drop) => typeof drop !== "string" || drop === "")) errors.push("drops: must be an array of non-empty strings");
  if (typeof feeds !== "object" || feeds === null) errors.push("feeds: must be an object");
  for (const [local, pin] of Object.entries(pins)) {
    if (!SOURCES.includes(pin.source)) errors.push(`${local}: unknown source ${pin.source}`);
    if (!STATUSES.includes(pin.status)) errors.push(`${local}: unknown status ${pin.status}`);
    if (!/^[0-9a-f]{40}$/.test(pin.sha ?? "")) errors.push(`${local}: sha must be a full sha`);
    if (!pin.path) errors.push(`${local}: path is required`);
    if (pin.status === "modified" && !pin.why) errors.push(`${local}: a modified pin needs a why`);
    if (pin.status !== "modified" && pin.why) errors.push(`${local}: only a modified pin has a why`);
    if (pin.hide && pin.status !== "renamed") errors.push(`${local}: hide needs status renamed`);
  }
  return errors;
}

export function listFiles(dir, root = dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...listFiles(full, root));
    else out.push(relative(root, full).split(sep).join("/"));
  }
  return out.sort();
}

export function sharedUpstreamsDir(repoRoot, env = GIT_ENV) {
  let common;
  try {
    common = resolve(repoRoot, execFileSync("git", ["rev-parse", "--git-common-dir"], {
      cwd: repoRoot, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env,
    }).trim());
  } catch {
    return join(repoRoot, ".upstreams");
  }
  return basename(common) === ".git" ? join(dirname(common), ".upstreams") : join(repoRoot, ".upstreams");
}

// Windows refuses the rename while a scanner still holds a handle on the new clone.
function moveClone(partial, dir) {
  for (let attempt = 1; ; attempt++) {
    try {
      renameSync(partial, dir);
      return;
    } catch (error) {
      if (attempt < 10 && ["EPERM", "EACCES", "EBUSY"].includes(error.code) && !existsSync(dir)) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
        continue;
      }
      rmSync(partial, { recursive: true, force: true });
      if (!existsSync(dir)) throw error;
      return;
    }
  }
}

export class Upstreams {
  constructor(dir) {
    this.dir = dir;
  }

  repoDir(source) {
    const dir = join(this.dir, source.replace("/", "__"));
    if (!existsSync(dir)) {
      mkdirSync(this.dir, { recursive: true });
      const partial = `${dir}.${process.pid}.partial`;
      execFileSync("git", ["clone", "--quiet", "--no-checkout", `https://github.com/${source}.git`, partial], { stdio: "inherit", env: GIT_ENV });
      moveClone(partial, dir);
    }
    return dir;
  }

  ensureSha(source, sha) {
    const dir = this.repoDir(source);
    try {
      execFileSync("git", ["cat-file", "-e", `${sha}^{commit}`], { cwd: dir, stdio: "ignore", env: GIT_ENV });
    } catch {
      execFileSync("git", ["fetch", "--quiet", "origin", sha], { cwd: dir, stdio: "inherit", env: GIT_ENV });
    }
    return dir;
  }

  show(source, sha, path) {
    const dir = this.ensureSha(source, sha);
    try {
      return execFileSync("git", ["show", `${sha}:${path}`], { cwd: dir, maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"], env: GIT_ENV });
    } catch {
      return null;
    }
  }
}

export function checkProvenance(repoRoot, upstreams) {
  const provenance = loadProvenance(repoRoot);
  const errors = validatePins(provenance);
  if (errors.length) return errors;
  const { pins, renames, drops = [], feeds } = provenance;
  const usedDrops = new Set();

  for (const [local, pin] of Object.entries(pins)) {
    const localFile = join(repoRoot, local);
    if (!existsSync(localFile)) {
      errors.push(`${local}: pinned file is missing`);
      continue;
    }
    if (pin.status === "modified") continue;
    const upstream = upstreams.show(pin.source, pin.sha, pin.path);
    if (upstream === null) {
      errors.push(`${local}: ${pin.source}@${pin.sha.slice(0, 8)} has no ${pin.path}`);
      continue;
    }
    if (pin.status === "renamed") {
      const renamed = applyRenames(upstream.toString("utf8"), renames);
      for (const drop of drops) if (renamed.includes(drop)) usedDrops.add(drop);
    }
    if (!readFileSync(localFile).equals(expectedText(upstream, pin, renames, drops))) {
      errors.push(`${local}: differs from ${pin.source}@${pin.sha.slice(0, 8)}:${pin.path} (status ${pin.status})`);
    }
  }

  for (const drop of drops) if (!usedDrops.has(drop)) errors.push(`drops: no renamed file has ${JSON.stringify(drop.slice(0, 60))}`);

  // A file in the plugin with no pin must not be a copy of a pstack-claude file.
  // The adapter manifests are pdstack's own.
  const ADAPTER_MANIFESTS = [".claude-plugin/", ".codex-plugin/"];
  const pstackClaude = feeds["michael-denyer/pstack-claude"];
  if (pstackClaude) {
    for (const rel of listFiles(join(repoRoot, PLUGIN_ROOT))) {
      const local = `${PLUGIN_ROOT}/${rel}`;
      if (pins[local] || ADAPTER_MANIFESTS.some((dir) => rel.startsWith(dir))) continue;
      const path = upstreamPathFor(local, renames);
      if (upstreams.show("michael-denyer/pstack-claude", pstackClaude, path) !== null) {
        errors.push(`${local}: copied from michael-denyer/pstack-claude:${path} but has no pin`);
      }
    }
  }
  return errors;
}
