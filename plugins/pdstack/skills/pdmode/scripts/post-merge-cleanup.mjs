#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { linkSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { loadForge, parseRemote } from "../../../scripts/forge/config.mjs";
import { invoke, openForge } from "../../../scripts/forge/forge.mjs";
import { DISPOSABLE, reflogWork } from "./worktree-audit.mjs";
import { foldersForWorktree } from "./xcode-derived-data.mjs";

// `--porcelain -z` output: NUL-separated fields, one record per worktree, the primary worktree first.
export function parseWorktrees(output) {
  const worktrees = [];
  for (const field of output.split("\0")) {
    if (field.startsWith("worktree ")) {
      worktrees.push({ path: field.slice("worktree ".length), branch: null, bare: false, prunable: false, locked: null });
    } else if (field === "bare") worktrees.at(-1).bare = true; else if (field.startsWith("branch refs/heads/")) worktrees.at(-1).branch = field.slice("branch refs/heads/".length);
    else if (field.startsWith("prunable")) worktrees.at(-1).prunable = true;
    else if (field.startsWith("locked")) worktrees.at(-1).locked = field.slice("locked ".length);
  }
  return worktrees;
}

// remotes.base and remotes.head name the remotes of the PR's repository and of the repository that
// holds its branch, the same one unless the PR came from a fork, or null when no remote names it.
export function plan({ pr, worktrees, localTip, headInClone, localInPr, remoteTip, reflogOnly, destination, remotes: { base, head }, login, sweep = null }) {
  const done = [];
  const held = [];
  if (pr.state !== "MERGED") {
    held.push({ target: `PR #${pr.number}`, reason: `PR is ${pr.state}, not merged` });
    return { done, held };
  }
  const branch = pr.headRefName;
  const unmerged = localTip && headInClone && !localInPr ? "local branch has commits that are not in the merged PR" : null;
  const lost = reflogOnly > 0
    ? `${reflogOnly} commit(s) that only a reflog reaches; keep them with git branch <name> <sha> first`
    : null;
  let branchFree = true;
  for (const tree of worktrees.filter((tree) => tree.branch === branch)) {
    const reason = tree.primary
      ? `the primary checkout is on ${branch}; switch it to ${pr.baseRefName}`
      : sweep && tree.path === sweep.worktree
        ? `the sweep runs in this worktree; run post-merge-cleanup.mjs ${pr.number} from another folder`
        : tree.locked !== null
          ? `worktree is locked: ${tree.locked || "no reason given"}`
          : tree.dirty.length
            ? `worktree has uncommitted work: ${tree.dirty.join(", ")}`
            : lost ?? unmerged;
    if (reason) {
      held.push({ target: tree.path, reason });
      branchFree = false;
    } else {
      done.push({ action: "remove-worktree", path: tree.path });
      for (const folder of tree.derivedData) done.push({ action: "remove-derived-data", path: folder, worktree: tree.path });
    }
  }
  const needsDestinationRemote = new Set();
  if (localTip) {
    if (!headInClone) needsDestinationRemote.add(branch);
    else if (unmerged) held.push({ target: branch, reason: unmerged });
    else if (!branchFree) held.push({ target: branch, reason: "a held worktree still holds the local branch" });
    else if (lost) held.push({ target: branch, reason: lost });
    else done.push({ action: "delete-local-branch", branch, expect: localTip });
  }
  // The branch of a PR from another person's fork is theirs to clean up.
  const ours = !pr.isCrossRepository || pr.headRepo?.split("/")[0].toLowerCase() === login?.toLowerCase();
  const remoteKnownGone = sweep !== null;
  if (ours && !remoteKnownGone) {
    if (!head) {
      if (pr.isCrossRepository) {
        held.push({ target: branch, reason: `no remote of this clone is ${pr.headRepo}, the fork that holds the branch; delete ${branch} there` });
      } else needsDestinationRemote.add(branch);
    } else if (remoteTip) {
      if (remoteTip === pr.headRefOid) done.push({ action: "delete-remote-branch", remote: head, branch, expect: remoteTip });
      else held.push({ target: `${head}/${branch}`, reason: "remote branch moved after the merge" });
    }
  }
  const trunk = worktrees.find((tree) => tree.branch === pr.baseRefName);
  if (!base) needsDestinationRemote.add(pr.baseRefName);
  else if (trunk?.modified.length) {
    held.push({ target: trunk.path, reason: `trunk checkout has uncommitted changes: ${trunk.modified.join(", ")}` });
  } else done.push({ action: "update-trunk", remote: base, branch: pr.baseRefName, path: trunk?.path ?? null });
  if (needsDestinationRemote.size) {
    held.push({
      target: [...needsDestinationRemote].join(", "),
      reason: `no remote of this clone is ${destination}, the repository the PR merged into; add one and run again`,
    });
  }
  return { done, held };
}

function git(cwd, ...args) {
  return remoteGit(undefined, cwd, ...args);
}

function remoteGit(timeout, cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: Infinity, timeout })
    .replace(/\n+$/, "");
}

function succeeds(run) {
  try {
    run();
    return true;
  } catch {
    return false;
  }
}

// `bin/` and `obj/` are .NET output only beside a project file. A hand-written `bin/` of scripts has none.
const DOTNET_OUTPUT = new Set(["bin", "obj"]);
const DOTNET_PROJECT = /\.(cs|fs|vb|es)proj$/;

// `name` is relative to `root`. Without a root, `bin/` and `obj/` count as work. An MSBuild task
// on macOS can write a Windows path, so `\` separates parts in the .NET check too.
export function rebuildable(name, root) {
  const msbuildParts = name.split(/[\\/]/);
  return name.split("/").some((part) => DISPOSABLE.has(part)) || msbuildParts.some((part, i) =>
    root && DOTNET_OUTPUT.has(part) && hasDotnetProject(join(root, ...msbuildParts.slice(0, i))));
}

function hasDotnetProject(dir) {
  try {
    return readdirSync(dir).some((file) => DOTNET_PROJECT.test(file));
  } catch {
    return false;
  }
}

// `--porcelain -z` records: "XY path", and a rename or copy adds its source path as the next field.
export function parseStatus(output) {
  const fields = output.split("\0");
  const entries = [];
  for (let i = 0; i < fields.length; i++) {
    if (!fields[i]) continue;
    const kind = fields[i].slice(0, 2);
    entries.push({ kind, name: fields[i].slice(3) });
    if (kind[0] === "R" || kind[0] === "C") i++;
  }
  return entries;
}

// An ignored folder that is not build output is listed file by file, so an empty one holds nothing.
function status(path) {
  const entries = parseStatus(git(path, "status", "--porcelain", "-z", "--untracked-files=all", "--ignored=matching", "--ignore-submodules=none"))
    .flatMap((entry) =>
      entry.kind === "!!" && entry.name.endsWith("/") && !rebuildable(entry.name, path)
        ? git(path, "ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--", entry.name)
          .split("\0")
          .filter(Boolean)
          .map((name) => ({ kind: "!!", name }))
        : [entry])
    .filter(({ kind, name }) => kind !== "!!" || !rebuildable(name, path));
  return {
    dirty: [...entries.map(({ name }) => name), ...submoduleWork(path)],
    modified: entries.filter(({ kind }) => kind !== "??" && kind !== "!!").map(({ name }) => name),
  };
}

// Superproject status lists neither ignored files nor unpushed commits inside an initialized
// submodule, and its git dir goes with the worktree.
function submoduleWork(path) {
  return git(path, "submodule", "foreach", "--quiet", "--recursive", "printf '%s\\0' \"$displaypath\"")
    .split("\0")
    .filter(Boolean)
    .flatMap((sub) => {
      const dir = join(path, sub);
      const ignored = git(dir, "ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory", "--no-empty-directory")
        .split("\0")
        .filter((name) => name && !rebuildable(name, dir))
        .map((name) => `${sub}/${name}`);
      const unpushed = Number(git(dir, "rev-list", "--count", "HEAD", "--branches", "--not", "--remotes"));
      return unpushed ? [...ignored, `${sub} (${unpushed} unpushed commit(s))`] : ignored;
    });
}

// Remote URLs as written, before insteadOf rewrites them, name the forge repository.
function remotesFor(cwd, destination, pr) {
  let config = "";
  try {
    config = git(cwd, "config", "--get-regexp", "^remote\\..+\\.url$");
  } catch (error) {
    if (error.status !== 1) throw error; // 1: no remote
  }
  const remotes = config.split("\n").filter(Boolean)
    .map((line) => /^remote\.(.+)\.url (.+)$/.exec(line))
    .filter(Boolean)
    .map(([, remote, url]) => ({ remote, repo: parseRemote(url) }));
  const named = (full) => {
    if (!full) return null;
    const [owner, name] = full.toLowerCase().split("/").slice(-2);
    return remotes.find(({ repo }) => repo?.owner.toLowerCase() === owner && repo.repo.toLowerCase() === name)?.remote ?? null;
  };
  const base = named(destination);
  return { base, head: pr.isCrossRepository ? named(pr.headRepo) : base };
}

async function readFacts(cwd, number, { timeout, remoteKnownGone }) {
  const forge = openForge({ ...loadForge(cwd), timeout });
  const view = await invoke(forge, "pr view", { number: Number(number) });
  const destination = (await invoke(forge, "repo view", {})).repo;
  const login = view.crossRepository ? await invoke(forge, "repo whoami", {}) : null;
  const pr = {
    number: view.number,
    state: view.state.toUpperCase(),
    headRefName: view.head.ref,
    headRefOid: view.head.sha,
    headRepo: view.head.repo,
    baseRefName: view.base.ref,
    isCrossRepository: view.crossRepository,
  };
  const records = parseWorktrees(git(cwd, "worktree", "list", "--porcelain", "-z"));
  const repo = records[0].path;
  const remotes = remotesFor(repo, destination, pr);
  const worktrees = records
    .map((tree, index) => ({ ...tree, primary: index === 0 }))
    .filter((tree) => !tree.bare && !tree.prunable && [pr.headRefName, pr.baseRefName].includes(tree.branch))
    .map((tree) => ({ ...tree, ...snapshot(tree.path) }));
  for (const tree of worktrees) tree.derivedData = tree.branch === pr.headRefName ? foldersForWorktree(tree.path) : [];
  const localTip = succeeds(() => git(repo, "rev-parse", "--verify", "--quiet", `refs/heads/${pr.headRefName}`))
    ? git(repo, "rev-parse", `refs/heads/${pr.headRefName}`)
    : null;
  let headInClone = !localTip || succeeds(() => git(repo, "cat-file", "-e", `${pr.headRefOid}^{commit}`));
  if (!headInClone && remotes.base) {
    remoteGit(timeout, repo, "fetch", "--no-tags", "--no-write-fetch-head", remotes.base, `refs/pull/${pr.number}/head`);
    headInClone = true;
  }
  const localInPr = localTip !== null && headInClone && succeeds(() => git(repo, "merge-base", "--is-ancestor", localTip, pr.headRefOid));
  const remoteTip = remotes.head && !remoteKnownGone
    ? /^([0-9a-f]+)\t/.exec(remoteGit(timeout, repo, "ls-remote", "--heads", remotes.head, `refs/heads/${pr.headRefName}`))?.[1] ?? null
    : null;
  const { reflogOnly, rewritten } = unreachableCommits(repo, pr, headInClone, remotes.head, worktrees.filter((tree) => tree.branch === pr.headRefName));
  return { repo, rewritten, facts: { pr, worktrees, localTip, headInClone, localInPr, remoteTip, reflogOnly, destination, remotes, login } };
}

const snapshot = (path) => ({ head: git(path, "rev-parse", "HEAD"), ...status(path) });

const sameWork = (before, now) => before.head === now.head && before.dirty.join("\0") === now.dirty.join("\0");

// reflogOnly counts commits that only a worktree's HEAD reflog reaches, which `git worktree remove`
// deletes. As in worktree-audit.mjs, a commit that the branch reflog lists, such as the tip before a
// rebase or an amend, is history the user rewrote. Deleting the branch leaves those unreachable, so
// they are listed as rewritten for recovery until git gc prunes them.
function unreachableCommits(repo, pr, headInClone, headRemote, trees) {
  const reflog = (cwd, command, ...args) => {
    try {
      return git(cwd, command, "--walk-reflogs", ...args);
    } catch {
      return "";
    }
  };
  const walk = (cwd, ref) => reflog(cwd, "rev-list", ref).split("\n").filter(Boolean);
  const branch = `refs/heads/${pr.headRefName}`;
  const tracking = headRemote && `refs/remotes/${headRemote}/${pr.headRefName}`;
  const branchLog = walk(repo, branch);
  const pushed = [...(tracking ? walk(repo, tracking) : []), ...(headInClone ? [pr.headRefOid] : [])].map((sha) => `^${sha}`);
  const revList = (args, revisions) =>
    execFileSync("git", ["rev-list", ...args, "--stdin"], {
      cwd: repo, encoding: "utf8", input: `${revisions.join("\n")}\n`, stdio: ["pipe", "pipe", "pipe"], maxBuffer: Infinity,
    }).split("\n").filter(Boolean);
  const heads = trees.flatMap((tree) => reflogWork(reflog(tree.path, "log", "--no-show-signature", "--format=%H%x09%gs", "HEAD")));
  const reflogOnly = heads.length
    ? revList(["--not", "--branches", "--tags", "--remotes"], [...heads, ...branchLog.map((sha) => `^${sha}`), ...pushed]).length
    : 0;
  const others = git(repo, "for-each-ref", "--format=%(refname)", "refs/heads", "refs/tags", "refs/remotes")
    .split("\n")
    .filter((ref) => ref && ref !== branch && ref !== tracking)
    .map((ref) => `^${ref}`);
  const rewritten = branchLog.length ? revList([], [...branchLog, ...pushed, ...others]) : [];
  return { reflogOnly, rewritten };
}

const ACTIONS = {
  "remove-worktree": (repo, { path }) => git(repo, "worktree", "remove", "--force", path),
  "remove-derived-data": (repo, { path }) => rmSync(path, { recursive: true, force: true }),
  "delete-local-branch": (repo, { branch, expect }) => {
    if (git(repo, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`) !== expect) throw new Error(`${branch} moved during the cleanup; run again`);
    git(repo, "branch", "-D", branch);
  },
  "delete-remote-branch": (repo, { remote, branch, expect }) =>
    git(repo, "push", `--force-with-lease=refs/heads/${branch}:${expect}`, remote, "--delete", branch),
  "update-trunk": (repo, { remote, branch, path }, timeout) =>
    path
      ? remoteGit(timeout, path, "pull", "--ff-only", remote, branch)
      : remoteGit(timeout, repo, "fetch", remote, `refs/heads/${branch}:refs/heads/${branch}`),
};

const failure = (error) => error.stderr?.toString().trim() || error.message;

async function cleanup(cwd, number, sweep = null) {
  const { repo, facts, rewritten } = await readFacts(cwd, number, { timeout: sweep?.timeout, remoteKnownGone: sweep !== null });
  const { done, held } = plan({ ...facts, sweep });
  const report = { pr: facts.pr.number, done: [], held };
  const kept = new Set();
  for (const step of done) {
    const target = step.path ?? step.branch;
    try {
      if (step.action === "remove-worktree" && !sameWork(facts.worktrees.find((tree) => tree.path === step.path), snapshot(step.path))) {
        held.push({ target, reason: "worktree changed during the cleanup; run again" });
        kept.add(step.path);
        continue;
      }
      if (step.action === "remove-derived-data" && kept.has(step.worktree)) continue;
      if (step.action === "delete-local-branch" && kept.size) {
        held.push({ target, reason: "a held worktree still holds the local branch" });
        continue;
      }
      ACTIONS[step.action](repo, step, sweep?.timeout);
      report.done.push(step);
    } catch (error) {
      held.push({ target, reason: `${step.action} failed: ${failure(error)}` });
      if (step.action === "remove-worktree") kept.add(step.path);
    }
  }
  if (report.done.some((step) => step.action === "delete-local-branch") && rewritten.length) report.rewritten = rewritten;
  return report;
}

export const SWEEP_EVERY = 60 * 60 * 1000;
const STALE_LOCK = 30 * 60 * 1000;
const NETWORK_TIMEOUT = 60 * 1000;

export function sweepFiles(commonDir) {
  const dir = join(commonDir, "pdstack");
  return { dir, result: join(dir, "sweep.json"), shown: join(dir, "sweep.shown"), lock: join(dir, "sweep.lock"), log: join(dir, "sweep.log") };
}

export function mtime(path) {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return null;
  }
}

export const lockLive = (lockMtime, now) => lockMtime !== null && now - lockMtime < STALE_LOCK;

export const sweepCandidates = ({ trunk, branches, remoteHeads }) =>
  branches.filter(({ name, remote, upstreamRef }) => name !== trunk && remote && remoteHeads.has(remote) && !remoteHeads.get(remote).has(upstreamRef));

const isString = (value) => typeof value === "string";
const isArray = (value, item) => Array.isArray(value) && value.every((entry) => entry !== null && typeof entry === "object" && item(entry));

export function parseSweepResult(value) {
  const valid = value !== null && typeof value === "object" && isString(value.at)
    && isArray(value.reports, ({ done, held }) => isArray(done, ({ action }) => isString(action)) && isArray(held, ({ target, reason }) => isString(target) && isString(reason)))
    && isArray(value.checked, ({ branch, tip, pr }) => isString(branch) && isString(tip) && (pr === null || Number.isInteger(pr)));
  return valid ? value : null;
}

export const sweepTimeout = (value) => (/^[1-9]\d*$/.test(value ?? "") ? Number(value) : NETWORK_TIMEOUT);

export const knownUnmerged = (checked, { name, tip }) => checked.some((entry) => entry.branch === name && entry.tip === tip && entry.pr === null);

// A PR from any fork can share the branch's name, so only a merged PR whose head is the local tip matches.
export const mergedPrAt = ({ name, tip }, prs) =>
  prs.find((pr) => pr.state === "merged" && pr.head.ref === name && pr.head.sha === tip) ?? null;

function readableRemoteHeads(cwd, remotes, timeout) {
  const heads = new Map();
  for (const remote of remotes) {
    try {
      heads.set(remote, new Set(remoteGit(timeout, cwd, "ls-remote", "--heads", remote).split("\n").filter(Boolean).map((line) => line.split("\t")[1])));
    } catch {}
  }
  return heads;
}

async function sweep(cwd, { timeout, checked: before }) {
  const forge = openForge({ ...loadForge(cwd), timeout });
  const { defaultBranch: trunk, repo: destination } = await invoke(forge, "repo view", {});
  const names = git(cwd, "remote").split("\n").filter(Boolean);
  const fallback = remotesFor(cwd, destination, { isCrossRepository: false }).base ?? "origin";
  const branches = git(cwd, "for-each-ref", "--format=%(refname:lstrip=2)%09%(objectname)%09%(upstream:remotename)%09%(upstream:remoteref)", "refs/heads")
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [name, tip, remote, upstreamRef] = line.split("\t");
      return { name, tip, remote: remote ? (names.includes(remote) ? remote : fallback) : null, upstreamRef };
    });
  const heads = readableRemoteHeads(cwd, new Set(branches.map(({ remote }) => remote).filter(Boolean)), timeout);
  let here = null;
  try {
    here = git(cwd, "rev-parse", "--show-toplevel");
  } catch {} // a bare repository has no worktree here
  const reports = [];
  const checked = [];
  for (const branch of sweepCandidates({ trunk, branches, remoteHeads: heads })) {
    if (knownUnmerged(before, branch)) {
      checked.push({ branch: branch.name, tip: branch.tip, pr: null });
      continue;
    }
    let listed;
    try {
      listed = (await invoke(forge, "pr list", { state: "merged", head: branch.name })).prs;
    } catch (error) {
      console.error(`post-merge-cleanup: skipped ${branch.name}: ${failure(error)}`);
      continue;
    }
    const pr = mergedPrAt(branch, listed);
    checked.push({ branch: branch.name, tip: branch.tip, pr: pr?.number ?? null });
    if (!pr) continue;
    try {
      reports.push(await cleanup(cwd, pr.number, { worktree: here, timeout }));
    } catch (error) {
      reports.push({ pr: pr.number, done: [], held: [{ target: `PR #${pr.number}`, reason: `cleanup failed: ${failure(error)}` }] });
    }
  }
  return { at: new Date().toISOString(), reports, checked };
}

export function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function contents(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

export function takeLock(lock) {
  const token = `${process.pid} ${randomUUID()}`;
  const create = () => succeeds(() => writeFileSync(lock, token, { flag: "wx" }));
  if (create()) return token;
  if (lockLive(mtime(lock), Date.now())) return null;
  const aside = `${lock}.${process.pid}.${Date.now()}.stale`;
  if (!succeeds(() => renameSync(lock, aside))) return null;
  const movedFreshLock = lockLive(mtime(aside), Date.now());
  if (movedFreshLock) succeeds(() => linkSync(aside, lock));
  rmSync(aside, { force: true });
  return !movedFreshLock && create() ? token : null;
}

export function releaseLock(lock, token) {
  if (contents(lock) === token) rmSync(lock, { force: true });
}

async function sweepMain(cwd) {
  let files;
  try {
    files = sweepFiles(resolve(cwd, git(cwd, "rev-parse", "--git-common-dir")));
    mkdirSync(files.dir, { recursive: true });
  } catch (error) {
    console.error(`post-merge-cleanup: ${failure(error)}`);
    return 2;
  }
  const token = takeLock(files.lock);
  if (!token) {
    console.error("post-merge-cleanup: another sweep is running in this repository");
    return 0;
  }
  let result;
  try {
    result = await sweep(cwd, { timeout: sweepTimeout(process.env.PDSTACK_SWEEP_TIMEOUT_MS), checked: parseSweepResult(readJson(files.result))?.checked ?? [] });
    const temp = `${files.result}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify(result, null, 2)}\n`);
    renameSync(temp, files.result);
  } catch (error) {
    console.error(`post-merge-cleanup: ${failure(error)}`);
    return 2;
  } finally {
    releaseLock(files.lock, token);
  }
  console.log(JSON.stringify(result, null, 2));
  return result.reports.some((report) => report.held.length) ? 1 : 0;
}

async function main(argv) {
  if (argv.length === 1 && argv[0] === "--merged") return sweepMain(process.cwd());
  if (argv.length !== 1 || !/^\d+$/.test(argv[0])) {
    console.error("usage: post-merge-cleanup.mjs <pr> | --merged");
    return 2;
  }
  let report;
  try {
    report = await cleanup(process.cwd(), argv[0]);
  } catch (error) {
    console.error(`post-merge-cleanup: ${failure(error)}`);
    return 2;
  }
  console.log(JSON.stringify(report, null, 2));
  return report.held.length ? 1 : 0;
}

// node leaves argv[1] unresolved and may set it to a non-file (`node -e ... arg`).
function invokedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return fileURLToPath(import.meta.url) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

if (invokedDirectly()) process.exitCode = await main(process.argv.slice(2));
