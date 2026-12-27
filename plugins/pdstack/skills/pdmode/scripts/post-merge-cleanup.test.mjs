import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, describe, test } from "node:test";

import { lockLive, mergedPrAt, parseStatus, parseSweepResult, parseWorktrees, plan, rebuildable, releaseLock, sweepCandidates, sweepTimeout, takeLock } from "./post-merge-cleanup.mjs";

const pr = { number: 7, state: "MERGED", headRefName: "feat", headRefOid: "f1", baseRefName: "main", isCrossRepository: false };
const tree = (path, branch, extra = {}) => ({ path, branch, locked: null, prunable: false, primary: false, dirty: [], modified: [], derivedData: [], ...extra });
const facts = (extra = {}) => ({
  pr,
  worktrees: [tree("/repo", "main", { primary: true }), tree("/wt/feat", "feat")],
  localTip: "f1",
  headInClone: true,
  localInPr: true,
  remoteTip: "f1",
  reflogOnly: 0,
  destination: "github.com/acme/app",
  remotes: { base: "origin", head: "origin" },
  login: null,
  ...extra,
});

describe("plan", () => {
  test("removes the worktree, deletes both branches, and updates trunk after a merge", () => {
    assert.deepEqual(plan(facts()), {
      done: [
        { action: "remove-worktree", path: "/wt/feat" },
        { action: "delete-local-branch", branch: "feat", expect: "f1" },
        { action: "delete-remote-branch", remote: "origin", branch: "feat", expect: "f1" },
        { action: "update-trunk", remote: "origin", branch: "main", path: "/repo" },
      ],
      held: [],
    });
  });

  test("holds the worktree and the branch while a reflog holds the only copy of a commit", () => {
    const { held, done } = plan(facts({ reflogOnly: 1 }));
    assert.deepEqual(held.map((item) => item.target), ["/wt/feat", "feat"]);
    assert.match(held[0].reason, /^1 commit\(s\) that only a reflog reaches/);
    assert.ok(!done.some((step) => step.action === "remove-worktree" || step.action === "delete-local-branch"));
  });

  test("deletes the Xcode DerivedData of a removed worktree, and keeps it for a held one", () => {
    const xcode = (extra) => [tree("/repo", "main", { primary: true }), tree("/wt/feat", "feat", { derivedData: ["/dd/App-abc"], ...extra })];
    assert.deepEqual(plan(facts({ worktrees: xcode() })).done.slice(0, 2), [
      { action: "remove-worktree", path: "/wt/feat" },
      { action: "remove-derived-data", path: "/dd/App-abc", worktree: "/wt/feat" },
    ]);
    assert.ok(!plan(facts({ worktrees: xcode({ dirty: ["todo.md"] }) })).done.some((step) => step.action === "remove-derived-data"));
  });

  test("holds everything until the PR reads merged", () => {
    assert.deepEqual(plan(facts({ pr: { ...pr, state: "OPEN" } })), {
      done: [],
      held: [{ target: "PR #7", reason: "PR is OPEN, not merged" }],
    });
  });

  test("holds a dirty or locked worktree and the branch it holds", () => {
    const dirty = plan(facts({ worktrees: [tree("/repo", "main", { primary: true }), tree("/wt/feat", "feat", { dirty: ["todo.md"] })] }));
    assert.deepEqual(dirty.held, [
      { target: "/wt/feat", reason: "worktree has uncommitted work: todo.md" },
      { target: "feat", reason: "a held worktree still holds the local branch" },
    ]);
    const locked = plan(facts({ worktrees: [tree("/repo", "main", { primary: true }), tree("/wt/feat", "feat", { locked: "agent" })] }));
    assert.equal(locked.held[0].reason, "worktree is locked: agent");
  });

  test("keeps a local branch with commits the PR does not have, its worktree, and its remote branch", () => {
    const reason = "local branch has commits that are not in the merged PR";
    for (const sweep of [null, { worktree: "/repo" }]) {
      const { held, done } = plan(facts({ localTip: "f2", localInPr: false, sweep }));
      assert.deepEqual(held, [{ target: "/wt/feat", reason }, { target: "feat", reason }]);
      assert.deepEqual(done.map((step) => step.action), sweep ? ["update-trunk"] : ["delete-remote-branch", "update-trunk"]);
    }
  });

  test("in a sweep, never deletes or holds a remote branch", () => {
    const sweep = { worktree: "/repo" };
    assert.deepEqual(plan(facts({ sweep })).done.map((step) => step.action), ["remove-worktree", "delete-local-branch", "update-trunk"]);
    const fork = plan(facts({ pr: { ...pr, isCrossRepository: true, headRepo: "me/app" }, remotes: { base: "origin", head: null }, remoteTip: null, login: "me", sweep }));
    assert.deepEqual(fork.held, []);
  });

  test("keeps a remote branch that moved after the merge", () => {
    assert.deepEqual(plan(facts({ remoteTip: "f3" })).held, [{ target: "origin/feat", reason: "remote branch moved after the merge" }]);
  });

  test("in a fork checkout, updates trunk from the parent's remote and deletes the branch from the fork's", () => {
    const fork = { ...pr, isCrossRepository: true, headRepo: "Me/app" };
    const { done } = plan(facts({ pr: fork, remotes: { base: "upstream", head: "origin" }, login: "me" }));
    assert.deepEqual(done.slice(-2), [
      { action: "delete-remote-branch", remote: "origin", branch: "feat", expect: "f1" },
      { action: "update-trunk", remote: "upstream", branch: "main", path: "/repo" },
    ]);
  });

  test("leaves the branch of another person's fork alone", () => {
    const theirs = { ...pr, isCrossRepository: true, headRepo: "ana/app" };
    for (const head of ["contributor", null]) {
      const { held, done } = plan(facts({ pr: theirs, remotes: { base: "origin", head }, login: "me" }));
      assert.deepEqual(held, []);
      assert.ok(!done.some((step) => step.action === "delete-remote-branch"));
    }
  });

  test("holds the branch of your fork that no remote names, and trunk when no remote is the PR's repository", () => {
    const fork = plan(facts({ pr: { ...pr, isCrossRepository: true, headRepo: "me/app" }, remotes: { base: "origin", head: null }, remoteTip: null, login: "me" }));
    assert.deepEqual(fork.held, [{ target: "feat", reason: "no remote of this clone is me/app, the fork that holds the branch; delete feat there" }]);
    const unnamed = plan(facts({ remotes: { base: null, head: null }, remoteTip: null }));
    const reason = "no remote of this clone is github.com/acme/app, the repository the PR merged into; add one and run again";
    assert.deepEqual(unnamed.held, [{ target: "feat, main", reason }]);
    assert.ok(!unnamed.done.some((step) => step.action === "update-trunk"));
  });

  test("gives one held entry, with the missing remote as its reason, when no remote can show the PR's head", () => {
    const { done, held } = plan(facts({ remotes: { base: null, head: null }, remoteTip: null, headInClone: false, localInPr: false }));
    assert.deepEqual(held, [{ target: "feat, main", reason: "no remote of this clone is github.com/acme/app, the repository the PR merged into; add one and run again" }]);
    assert.deepEqual(done, [{ action: "remove-worktree", path: "/wt/feat" }]);
  });

  test("holds trunk for a changed tracked file but not for an untracked one, and updates the ref when no checkout has it", () => {
    const changed = plan(facts({ worktrees: [tree("/repo", "main", { primary: true, dirty: ["a.txt"], modified: ["a.txt"] })] }));
    assert.deepEqual(changed.held, [{ target: "/repo", reason: "trunk checkout has uncommitted changes: a.txt" }]);
    const untracked = plan(facts({ worktrees: [tree("/repo", "main", { primary: true, dirty: [".DS_Store"] })] }));
    assert.deepEqual(untracked.held, []);
    const noCheckout = plan(facts({ worktrees: [tree("/repo", "other", { primary: true })] }));
    assert.deepEqual(noCheckout.done.at(-1), { action: "update-trunk", remote: "origin", branch: "main", path: null });
  });

  test("holds the worktree a sweep runs in, and the branch it holds", () => {
    assert.deepEqual(plan(facts({ sweep: { worktree: "/wt/feat" } })).held, [
      { target: "/wt/feat", reason: "the sweep runs in this worktree; run post-merge-cleanup.mjs 7 from another folder" },
      { target: "feat", reason: "a held worktree still holds the local branch" },
    ]);
  });

  test("does nothing but update trunk on a rerun", () => {
    const rerun = plan(facts({ worktrees: [tree("/repo", "main", { primary: true })], localTip: null, localInPr: false, remoteTip: null }));
    assert.deepEqual(rerun, { done: [{ action: "update-trunk", remote: "origin", branch: "main", path: "/repo" }], held: [] });
  });
});

test("sweepCandidates takes each pushed branch other than trunk whose upstream ref is gone", () => {
  const branches = [["main", "origin", "main"], ["gone", "origin", "gone"], ["kept", "origin", "kept"], ["on-main", "origin", "main"],
    ["renamed", "origin", "old-name"], ["never-pushed", null, ""], ["unreadable", "mirror", "unreadable"]]
    .map(([name, remote, ref]) => ({ name, tip: "t", remote, upstreamRef: ref && `refs/heads/${ref}` }));
  const remoteHeads = new Map([["origin", new Set(["refs/heads/main", "refs/heads/kept", "refs/heads/renamed"])]]);
  assert.deepEqual(sweepCandidates({ trunk: "main", branches, remoteHeads }).map(({ name }) => name), ["gone", "renamed"]);
});

test("mergedPrAt matches only a merged PR whose head is the branch at its local tip", () => {
  const listed = (number, state, ref, sha) => ({ number, state, head: { ref, sha } });
  const branch = { name: "docs", tip: "aaa" };
  assert.equal(mergedPrAt(branch, [listed(9, "merged", "docs", "bbb"), listed(8, "open", "docs", "aaa")]), null, "a stranger's fork PR, and an open PR");
  assert.equal(mergedPrAt(branch, [listed(9, "merged", "docs", "bbb"), listed(4, "merged", "docs", "aaa")]).number, 4);
});

test("parseSweepResult keeps a well-formed result and rejects each wrong shape", () => {
  const good = { at: "x", reports: [{ pr: 7, done: [{ action: "update-trunk" }], held: [{ target: "main", reason: "r" }] }], checked: [{ branch: "feat", tip: "f1", pr: null }] };
  assert.equal(parseSweepResult(good), good);
  for (const bad of [null, "x", [], { ...good, checked: {} }, { ...good, checked: [null] }, { at: "x", checked: [] }, { ...good, reports: [{ done: [], held: [null] }] }, { ...good, at: 1 }]) {
    assert.equal(parseSweepResult(bad), null, JSON.stringify(bad));
  }
});

test("sweepTimeout takes only a positive whole number of milliseconds", () => {
  assert.equal(sweepTimeout("1500"), 1500);
  for (const value of [undefined, "", "0", "-1", "1.5", "1e3", "abc"]) assert.equal(sweepTimeout(value), 60_000, String(value));
});

test("lockLive treats a lock older than 30 minutes as stale", () => {
  const now = Date.parse("2026-12-27T12:00:00Z");
  assert.equal(lockLive(null, now), false);
  assert.equal(lockLive(now - 29 * 60_000, now), true);
  assert.equal(lockLive(now - 31 * 60_000, now), false);
});

test("releaseLock leaves a lock that another sweep took over after ours went stale", () => {
  const dir = mkdtempSync(join(tmpdir(), "sweep-lock-"));
  try {
    const lock = join(dir, "sweep.lock");
    const first = takeLock(lock);
    assert.ok(first);
    assert.equal(takeLock(lock), null, "a fresh lock blocks a second sweep");
    const old = new Date(Date.now() - 31 * 60_000);
    utimesSync(lock, old, old);
    const second = takeLock(lock);
    assert.ok(second && second !== first);
    releaseLock(lock, first);
    assert.equal(readFileSync(lock, "utf8"), second, "the stale owner's release keeps the new lock");
    releaseLock(lock, second);
    assert.ok(!existsSync(lock));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("rebuildable accepts build output and not user files", () => {
  assert.ok(rebuildable("build/App.o"));
  assert.ok(rebuildable("Modules/Core/.build/debug"));
  assert.ok(!rebuildable(".swiftpm/configuration/registries.json"));
  assert.ok(!rebuildable(".env"));
  assert.ok(rebuildable("TestResults/App.UnitTests-report.html"));
  assert.ok(rebuildable(".content-collections/cache/compare/hangfire/47de51"));
  assert.ok(!rebuildable("build\\notes.md"), "a file name with a backslash, not a build/ folder");
});

test("rebuildable accepts bin/ and obj/ only beside a .NET project file", () => {
  const root = mkdtempSync(join(tmpdir(), "rebuildable-"));
  try {
    mkdirSync(join(root, "src", "App"), { recursive: true });
    writeFileSync(join(root, "src", "App", "App.csproj"), "<Project />");
    assert.ok(rebuildable("src/App/bin/Debug/net10.0/App.dll", root));
    assert.ok(rebuildable("src/App/obj/", root));
    assert.ok(!rebuildable("tools/bin/deploy.sh", root));
    assert.ok(!rebuildable("src/bin/deploy.sh", root));
    assert.ok(!rebuildable("src/App/bin/App.dll"), "no root, so bin/ counts as work");
    mkdirSync(join(root, "frontend"));
    writeFileSync(join(root, "frontend", "frontend.esproj"), "<Project />");
    assert.ok(rebuildable("frontend/obj/Debug/package.g.props", root));
    assert.ok(rebuildable("frontend/obj\\Debug/\\package.g.props", root), "a Windows path that an MSBuild task wrote on macOS");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("parseStatus keeps names exact and skips the source path of a rename", () => {
  assert.deepEqual(parseStatus(["!! notes-café/", "R  new.txt", "old.txt", "?? a b.txt", ""].join("\0")), [
    { kind: "!!", name: "notes-café/" },
    { kind: "R ", name: "new.txt" },
    { kind: "??", name: "a b.txt" },
  ]);
});

test("parseWorktrees reads path, branch, lock, and prune state", () => {
  const output = ["worktree /repo", "HEAD a", "branch refs/heads/main", "", "worktree /wt/x", "HEAD b", "detached", "locked", "",
    "worktree /wt/y", "HEAD c", "branch refs/heads/y", "prunable gitdir file points to non-existent location", ""].join("\0");
  assert.deepEqual(parseWorktrees(output), [
    { path: "/repo", branch: "main", bare: false, prunable: false, locked: null },
    { path: "/wt/x", branch: null, bare: false, prunable: false, locked: "" },
    { path: "/wt/y", branch: "y", bare: false, prunable: true, locked: null },
  ]);
});

describe("post-merge-cleanup.mjs against real repositories", { skip: process.platform === "win32" }, () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "post-merge-")));
  after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "gitconfig"), "");
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: join(root, "gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.com",
  };
  const git = (cwd, ...args) => execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

  const remoteUrl = (owner, name) => `https://github.com/${owner}/${name}.git`;
  function insteadOfBareRepo(url, path) {
    git(root, "config", "--global", `url.${path}.insteadOf`, url);
    return url;
  }

  function scenario(name, { amend = false, autosquash = false, fork = false, upstream = fork, pushedElsewhere = false } = {}) {
    const dir = join(root, name);
    mkdirSync(dir);
    const parent = join(dir, "parent.git");
    git(dir, "init", "--quiet", "--bare", "--initial-branch=main", parent);
    const seed = join(dir, "seed");
    git(dir, "clone", "--quiet", parent, seed);
    writeFileSync(join(seed, "a.txt"), "a\n");
    git(seed, "add", "a.txt");
    git(seed, "commit", "--quiet", "-m", "base");
    git(seed, "push", "--quiet", "origin", "main");
    const parentUrl = insteadOfBareRepo(remoteUrl("acme", name), parent);
    const fromFork = fork ? join(dir, "fork.git") : parent;
    if (fork) git(dir, "clone", "--quiet", "--bare", parent, fromFork);
    const repo = join(dir, "repo");
    git(dir, "clone", "--quiet", fork ? insteadOfBareRepo(remoteUrl("me", name), fromFork) : parentUrl, repo);
    if (upstream) {
      git(repo, "remote", "add", "upstream", parentUrl);
      git(repo, "fetch", "--quiet", "upstream");
    }
    const worktree = join(dir, "worktrees", "feat");
    git(repo, "worktree", "add", "--quiet", "-b", "feat", worktree);
    writeFileSync(join(worktree, "b.txt"), "b\n");
    git(worktree, "add", "b.txt");
    git(worktree, "commit", "--quiet", "-m", "feat");
    if (amend) git(worktree, "commit", "--quiet", "--amend", "-m", "feat, amended");
    if (autosquash) {
      for (const [file, message] of [["c.txt", "more"], ["b.txt", "fixup! feat"], ["c.txt", "fixup! more"]]) {
        appendFileSync(join(worktree, file), `${message}\n`);
        git(worktree, "add", file);
        git(worktree, "commit", "--quiet", "-m", message);
      }
      git(worktree, "-c", "sequence.editor=:", "rebase", "--quiet", "-i", "--autosquash", "main");
    }
    git(worktree, "push", "--quiet", "-u", "origin", "feat");
    let head = git(worktree, "rev-parse", "HEAD");
    if (pushedElsewhere) {
      const other = join(dir, "other");
      git(dir, "clone", "--quiet", "--branch", "feat", fromFork, other);
      writeFileSync(join(other, "c.txt"), "c\n");
      git(other, "add", "c.txt");
      git(other, "commit", "--quiet", "-m", "suggestion");
      git(other, "push", "--quiet", "origin", "feat");
      head = git(other, "rev-parse", "HEAD");
    }
    const merger = join(dir, "merger");
    git(dir, "clone", "--quiet", parent, merger);
    git(merger, "fetch", "--quiet", fromFork, "feat");
    git(merger, "merge", "--quiet", "--squash", "FETCH_HEAD");
    git(merger, "commit", "--quiet", "-m", "feat (#7)");
    git(merger, "push", "--quiet", "origin", "main");
    const bin = join(dir, "bin");
    mkdirSync(bin);
    const view = {
      number: 7, state: "MERGED", headRefName: "feat", headRefOid: head, baseRefName: "main", isCrossRepository: fork,
      headRepository: { name }, headRepositoryOwner: { login: fork ? "me" : "acme" },
    };
    const prsFile = join(bin, "prs.json");
    const ghLog = join(bin, "gh.log");
    const ghCalls = (pattern) => (existsSync(ghLog) ? readFileSync(ghLog, "utf8").split("\n").filter((line) => pattern.test(line)).length : 0);
    const listPrs = (prs) => writeFileSync(prsFile, JSON.stringify(prs));
    listPrs({ feat: [{ number: 7, state: "MERGED", isDraft: false, headRefName: "feat", headRefOid: head }] });
    const repoView = { html_url: `https://github.com/acme/${name}`, full_name: `acme/${name}`, default_branch: "main" };
    writeFileSync(join(bin, "gh"), `#!${process.execPath}
const args = process.argv.slice(2);
const api = args[0] === "api" ? args[1] : null;
const flag = (name) => args.includes(name) ? args[args.indexOf(name) + 1] : null;
require("fs").appendFileSync(${JSON.stringify(ghLog)}, args.join(" ") + "\\n");
const list = args[0] === "pr" && args[1] === "list" ? JSON.parse(require("fs").readFileSync(${JSON.stringify(prsFile)}, "utf8"))[flag("--head")] ?? [] : null;
if (list === "hang") Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 600_000);
const reply = list ?? (api === "repos/{owner}/{repo}" ? ${JSON.stringify(repoView)} : api === "user" ? { login: "me" } : ${JSON.stringify(view)});
process.stdout.write(JSON.stringify(reply));
`);
    chmodSync(join(bin, "gh"), 0o755);
    const run = (cwd = repo, args = ["7"], extraEnv = {}) => {
      const result = spawnSync(process.execPath, [join(import.meta.dirname, "post-merge-cleanup.mjs"), ...args], {
        cwd, env: { ...env, PATH: `${bin}${delimiter}${env.PATH}`, ...extraEnv }, encoding: "utf8",
      });
      return { status: result.status, report: result.stdout ? JSON.parse(result.stdout) : null, stderr: result.stderr };
    };
    return { dir, parent, fork: fromFork, repo, worktree, head, bin, run, listPrs, ghCalls };
  }

  test("cleans up a squash-merged PR, and a rerun has nothing left to do", () => {
    const { parent, repo, worktree, run } = scenario("clean");
    writeFileSync(join(repo, ".git", "info", "exclude"), "build/\n");
    mkdirSync(join(worktree, "build"));
    writeFileSync(join(worktree, "build", "App.o"), "o");
    const first = run();
    assert.equal(first.status, 0, first.stderr);
    assert.deepEqual(first.report.held, []);
    assert.ok(!existsSync(worktree), "worktree and its ignored build/ output removed");
    assert.equal(git(repo, "branch", "--list", "feat"), "", "local branch deleted");
    assert.equal(git(repo, "ls-remote", "--heads", "origin", "feat"), "", "remote branch deleted");
    assert.equal(git(repo, "rev-parse", "main"), git(parent, "rev-parse", "main"), "trunk fast-forwarded");
    const second = run();
    assert.equal(second.status, 0, second.stderr);
    assert.deepEqual(second.report.done.map((step) => step.action), ["update-trunk"]);
  });

  test("in a fork checkout, fast-forwards trunk from upstream and deletes the branch from the fork", () => {
    const { parent, fork, repo, worktree, run } = scenario("fork", { fork: true });
    const result = run();
    assert.equal(result.status, 0, JSON.stringify(result.report) + result.stderr);
    assert.ok(!existsSync(worktree), "worktree removed");
    assert.equal(git(repo, "rev-parse", "main"), git(parent, "rev-parse", "main"), "trunk has the merge from upstream");
    assert.equal(git(fork, "branch", "--list", "feat"), "", "branch deleted from the fork");
  });

  test("in a fork checkout with no remote for the parent, holds only trunk, with that reason", () => {
    const { fork, repo, worktree, run } = scenario("fork-no-upstream", { fork: true, upstream: false });
    const before = git(repo, "rev-parse", "main");
    const result = run();
    assert.equal(result.status, 1, result.stderr);
    assert.deepEqual(result.report.held, [
      { target: "main", reason: "no remote of this clone is github.com/acme/fork-no-upstream, the repository the PR merged into; add one and run again" },
    ]);
    assert.ok(!existsSync(worktree), "worktree removed");
    assert.equal(git(fork, "branch", "--list", "feat"), "", "branch deleted from the fork");
    assert.equal(git(repo, "rev-parse", "main"), before, "trunk left as it was");
  });

  test("when no remote names the PR's repository and the clone lacks its head, holds one entry with that reason", () => {
    const { repo, worktree, run } = scenario("renamed", { pushedElsewhere: true });
    git(repo, "remote", "set-url", "origin", insteadOfBareRepo(remoteUrl("acme", "old-name"), join(root, "renamed", "parent.git")));
    const result = run();
    assert.equal(result.status, 1, result.stderr);
    assert.deepEqual(result.report.held, [
      { target: "feat, main", reason: "no remote of this clone is github.com/acme/renamed, the repository the PR merged into; add one and run again" },
    ]);
    assert.equal(git(repo, "branch", "--list", "feat").trim(), "feat", "local branch kept");
    assert.ok(!existsSync(worktree), "clean worktree removed, its commits kept on the branch");
  });

  test("holds a worktree with an untracked file and still deletes the remote branch", () => {
    const { repo, worktree, run } = scenario("untracked");
    writeFileSync(join(worktree, "todo.md"), "- [ ] x\n");
    const result = run();
    assert.equal(result.status, 1);
    assert.deepEqual(result.report.held.map((item) => item.reason), [
      "worktree has uncommitted work: todo.md",
      "a held worktree still holds the local branch",
    ]);
    assert.ok(existsSync(join(worktree, "todo.md")), "untracked file kept");
    assert.equal(git(repo, "ls-remote", "--heads", "origin", "feat"), "", "remote branch deleted");
  });

  test("passes an empty ignored folder and holds a user file inside one", () => {
    const { repo, worktree, run } = scenario("swiftpm");
    writeFileSync(join(repo, ".git", "info", "exclude"), ".swiftpm/\n");
    mkdirSync(join(worktree, ".swiftpm", "xcode"), { recursive: true });
    mkdirSync(join(worktree, ".swiftpm", "configuration"));
    writeFileSync(join(worktree, ".swiftpm", "configuration", "registries.json"), "{}");
    const held = run();
    assert.equal(held.status, 1);
    assert.equal(held.report.held[0].reason, "worktree has uncommitted work: .swiftpm/configuration/registries.json");
    rmSync(join(worktree, ".swiftpm", "configuration"), { recursive: true });
    const clean = run();
    assert.equal(clean.status, 0, clean.stderr);
    assert.ok(!existsSync(worktree), "worktree removed");
  });

  test("cleans up in a bare clone with worktrees", () => {
    const { dir, parent, run } = scenario("bare");
    const bare = join(dir, "bare.git");
    git(dir, "clone", "--quiet", "--bare", remoteUrl("acme", "bare"), bare);
    const trunk = join(dir, "bare-worktrees", "main");
    const feat = join(dir, "bare-worktrees", "feat");
    git(bare, "worktree", "add", "--quiet", trunk, "main");
    git(bare, "worktree", "add", "--quiet", feat, "feat");
    git(trunk, "reset", "--quiet", "--hard", "HEAD~1");
    const result = run(bare);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(!existsSync(feat), "worktree removed");
    assert.equal(git(bare, "branch", "--list", "feat"), "", "local branch deleted");
    assert.equal(git(trunk, "rev-parse", "HEAD"), git(parent, "rev-parse", "main"), "trunk fast-forwarded");
  });

  test("holds an ignored folder with a non-ASCII name", () => {
    const { repo, worktree, run } = scenario("unicode");
    writeFileSync(join(repo, ".git", "info", "exclude"), "notes-*/\n");
    mkdirSync(join(worktree, "notes-café"));
    writeFileSync(join(worktree, "notes-café", "plan.md"), "x");
    const result = run();
    assert.equal(result.status, 1);
    assert.equal(result.report.held[0].reason, "worktree has uncommitted work: notes-café/plan.md");
    assert.ok(existsSync(join(worktree, "notes-café", "plan.md")), "file kept");
  });

  test("holds a commit that only the worktree's HEAD reflog reaches", () => {
    const { repo, worktree, run } = scenario("reflog");
    git(worktree, "switch", "--quiet", "--detach");
    writeFileSync(join(worktree, "c.txt"), "c\n");
    git(worktree, "add", "c.txt");
    git(worktree, "commit", "--quiet", "-m", "detached");
    git(worktree, "switch", "--quiet", "feat");
    const result = run();
    assert.equal(result.status, 1);
    assert.match(result.report.held[0].reason, /^1 commit\(s\) that only a reflog reaches/);
    assert.ok(existsSync(worktree), "worktree kept");
    assert.notEqual(git(repo, "branch", "--list", "feat"), "", "local branch kept");
  });

  function conflictFixOnDetachedHead(worktree) {
    for (const branch of ["side", "other"]) {
      git(worktree, "switch", "--quiet", "-c", branch, "main");
      writeFileSync(join(worktree, "a.txt"), `${branch}\n`);
      git(worktree, "commit", "--quiet", "-am", branch);
    }
    assert.throws(() => git(worktree, "rebase", "--quiet", "other", git(worktree, "rev-parse", "side")));
    writeFileSync(join(worktree, "a.txt"), "resolved\n");
    git(worktree, "add", "a.txt");
    git(worktree, "-c", "core.editor=true", "rebase", "--continue");
    git(worktree, "switch", "--quiet", "feat");
  }

  function rebaseFeatOntoOtherWithConflict(worktree, startRebase) {
    writeFileSync(join(worktree, "a.txt"), "mine\n");
    git(worktree, "commit", "--quiet", "-am", "mine");
    assert.throws(startRebase);
    writeFileSync(join(worktree, "a.txt"), "resolved again\n");
    git(worktree, "add", "a.txt");
    git(worktree, "-c", "core.editor=true", "rebase", "--continue");
  }

  function assertHeldForReflog({ repo, worktree, run }) {
    const result = run();
    assert.equal(result.status, 1);
    assert.match(result.report.held[0].reason, /^1 commit\(s\) that only a reflog reaches/, JSON.stringify(result.report));
    assert.ok(existsSync(worktree), "worktree kept");
    assert.notEqual(git(repo, "branch", "--list", "feat"), "", "local branch kept");
  }

  test("holds a conflict fix that only a rebase on a detached HEAD wrote", () => {
    const setup = scenario("detached-rebase");
    conflictFixOnDetachedHead(setup.worktree);
    assertHeldForReflog(setup);
  });

  test("holds that conflict fix after a later pull from a URL rebases the branch through a conflict", () => {
    const setup = scenario("detached-then-pull");
    conflictFixOnDetachedHead(setup.worktree);
    rebaseFeatOntoOtherWithConflict(setup.worktree, () =>
      git(setup.worktree, "-c", "pull.rebase=true", "pull", "--quiet", `file://${setup.repo}`, "other"));
    assert.match(git(setup.worktree, "log", "--walk-reflogs", "--format=%gs", "HEAD"), /^pull --quiet file:\/\/.* other \(start\)/m);
    assertHeldForReflog(setup);
  });

  test("holds that conflict fix after a later rebase under its own reflog action finishes on the branch", () => {
    const setup = scenario("detached-then-sync");
    conflictFixOnDetachedHead(setup.worktree);
    rebaseFeatOntoOtherWithConflict(setup.worktree, () =>
      execFileSync("git", ["rebase", "--quiet", "other"], { cwd: setup.worktree, env: { ...env, GIT_REFLOG_ACTION: "sync" }, stdio: "pipe" }));
    assert.match(git(setup.worktree, "log", "--walk-reflogs", "--format=%gs", "HEAD"), /^rebase \(finish\): returning to refs\/heads\/feat$[^]*^sync \(start\)/m);
    assertHeldForReflog(setup);
  });

  test("cleans up after an autosquash rebase, whose replaced picks only the HEAD reflog lists", () => {
    const { repo, worktree, run } = scenario("autosquash", { autosquash: true });
    const result = run();
    assert.equal(result.status, 0, JSON.stringify(result.report) + result.stderr);
    assert.ok(!existsSync(worktree), "worktree removed");
    assert.equal(git(repo, "branch", "--list", "feat"), "", "local branch deleted");
  });

  test("treats a tip that an amend replaced before the push as rewritten history, also on a rerun", () => {
    const { worktree, run } = scenario("amended", { amend: true });
    writeFileSync(join(worktree, "todo.md"), "x");
    const first = run();
    assert.deepEqual(first.report.held.map((item) => item.reason), [
      "worktree has uncommitted work: todo.md",
      "a held worktree still holds the local branch",
    ]);
    rmSync(join(worktree, "todo.md"));
    const second = run();
    assert.equal(second.status, 0, JSON.stringify(second.report));
    assert.ok(!existsSync(worktree), "worktree removed");
    assert.equal(second.report.rewritten.length, 1, "the tip before the amend is listed for recovery");
  });

  test("holds an ignored file and an unpushed commit inside a submodule", () => {
    const { dir, worktree, run } = scenario("submodule");
    const lib = join(dir, "lib");
    git(dir, "init", "--quiet", "--initial-branch=main", lib);
    writeFileSync(join(lib, "l.txt"), "l\n");
    git(lib, "add", "l.txt");
    git(lib, "commit", "--quiet", "-m", "lib");
    const sub = join(dir, "sub-origin.git");
    git(dir, "clone", "--quiet", "--bare", lib, sub);
    git(worktree, "-c", "protocol.file.allow=always", "submodule", "add", "--quiet", sub, "sub");
    git(worktree, "commit", "--quiet", "-m", "add sub");
    writeFileSync(join(worktree, "sub", ".env"), "x");
    writeFileSync(join(worktree, "sub", ".gitignore"), ".env\n");
    git(join(worktree, "sub"), "add", ".gitignore");
    git(join(worktree, "sub"), "commit", "--quiet", "-m", "local only");
    const result = run();
    assert.equal(result.status, 1);
    assert.match(result.report.held[0].reason, /sub\/\.env/);
    assert.match(result.report.held[0].reason, /sub \(1 unpushed commit\(s\)\)/);
    assert.ok(existsSync(join(worktree, "sub", ".env")), "submodule file kept");
  });

  test("keeps a local branch with a commit that never reached the PR", () => {
    const { repo, worktree, run } = scenario("unpushed");
    writeFileSync(join(worktree, "c.txt"), "c\n");
    git(worktree, "add", "c.txt");
    git(worktree, "commit", "--quiet", "-m", "late");
    git(worktree, "switch", "--quiet", "--detach");
    const result = run();
    assert.equal(result.status, 1);
    assert.deepEqual(result.report.held, [{ target: "feat", reason: "local branch has commits that are not in the merged PR" }]);
    assert.notEqual(git(repo, "branch", "--list", "feat"), "", "local branch kept");
  });
  const branchWithWorktree = (repo, dir, branch) => {
    const path = join(dir, "worktrees", branch);
    git(repo, "worktree", "add", "--quiet", "-b", branch, path, "main");
    return path;
  };
  const commitIn = (path, file) => {
    writeFileSync(join(path, file), `${file}\n`);
    git(path, "add", file);
    git(path, "commit", "--quiet", "-m", file);
    return git(path, "rev-parse", "HEAD");
  };
  const deleteRemote = (repo, branch) => git(repo, "push", "--quiet", "origin", "--delete", branch);
  const sweepKeeps = ({ repo, run }, branch, worktree, { remote = true } = {}) => {
    const result = run(repo, ["--merged"]);
    assert.equal(result.status, 0, JSON.stringify(result.report) + result.stderr);
    assert.deepEqual(result.report.reports, []);
    assert.ok(existsSync(worktree), "worktree kept");
    assert.notEqual(git(repo, "branch", "--list", branch), "", "local branch kept");
    assert.equal(git(repo, "ls-remote", "--heads", "origin", branch) !== "", remote, "remote branch left as it was");
  };

  test("--merged cleans a branch whose remote copy is gone and whose tip is the merged PR's head, and records the result", () => {
    const { dir, repo, worktree, run } = scenario("sweep");
    deleteRemote(repo, "feat");
    const wip = branchWithWorktree(repo, dir, "wip");
    git(repo, "branch", "local-only", "main");
    const result = run(repo, ["--merged"]);
    assert.equal(result.status, 0, JSON.stringify(result.report) + result.stderr);
    assert.deepEqual(result.report.reports.map((report) => report.pr), [7]);
    assert.ok(!result.report.reports[0].done.some((step) => step.action === "delete-remote-branch"));
    assert.ok(!existsSync(worktree), "merged worktree removed");
    assert.equal(git(repo, "branch", "--list", "feat"), "", "merged branch deleted");
    assert.ok(existsSync(wip), "unpushed worktree kept");
    assert.deepEqual(git(repo, "branch", "--list", "--format=%(refname:short)").split("\n"), ["local-only", "main", "wip"]);
    const saved = JSON.parse(readFileSync(join(repo, ".git", "pdstack", "sweep.json"), "utf8"));
    assert.deepEqual(saved, result.report);
    assert.ok(!existsSync(join(repo, ".git", "pdstack", "sweep.lock")), "lock removed");
  });

  test("--merged keeps a merged branch whose remote copy is still there", () => {
    const setup = scenario("sweep-remote");
    sweepKeeps(setup, "feat", setup.worktree);
  });

  test("--merged keeps a branch with commits after its PR merged, with or without its remote copy", () => {
    const setup = scenario("sweep-reuse");
    commitIn(setup.worktree, "follow-up.txt");
    sweepKeeps(setup, "feat", setup.worktree);
    deleteRemote(setup.repo, "feat");
    sweepKeeps(setup, "feat", setup.worktree, { remote: false });
  });

  test("--merged keeps a branch whose name only a stranger's merged fork PR shares", () => {
    const setup = scenario("sweep-fork-name");
    const docs = branchWithWorktree(setup.repo, setup.dir, "docs");
    const mine = commitIn(docs, "docs.txt");
    git(docs, "push", "--quiet", "-u", "origin", "docs");
    setup.listPrs({ docs: [
      { number: 9, state: "MERGED", isDraft: false, headRefName: "docs", headRefOid: "b".repeat(40) },
      { number: 8, state: "OPEN", isDraft: false, headRefName: "docs", headRefOid: mine },
    ] });
    sweepKeeps(setup, "docs", docs);
    deleteRemote(setup.repo, "docs");
    sweepKeeps(setup, "docs", docs, { remote: false });
  });

  test("--merged keeps a long-lived branch that a merged PR promoted and direct pushes still feed", () => {
    const setup = scenario("sweep-staging");
    const staging = branchWithWorktree(setup.repo, setup.dir, "staging");
    const promoted = commitIn(staging, "staged.txt");
    git(staging, "push", "--quiet", "-u", "origin", "staging");
    setup.listPrs({ staging: [{ number: 5, state: "MERGED", isDraft: false, headRefName: "staging", headRefOid: promoted }] });
    commitIn(staging, "hotfix.txt");
    git(staging, "push", "--quiet");
    sweepKeeps(setup, "staging", staging);
  });

  test("--merged holds the worktree it runs in", () => {
    const { repo, worktree, run } = scenario("sweep-here");
    deleteRemote(repo, "feat");
    const result = run(worktree, ["--merged"]);
    assert.equal(result.status, 1, result.stderr);
    assert.deepEqual(result.report.reports[0].held, [
      { target: worktree, reason: "the sweep runs in this worktree; run post-merge-cleanup.mjs 7 from another folder" },
      { target: "feat", reason: "a held worktree still holds the local branch" },
    ]);
    assert.ok(existsSync(worktree), "worktree kept");
    assert.notEqual(git(repo, "branch", "--list", "feat"), "", "local branch kept");
  });

  test("--merged does nothing while another sweep holds a fresh lock, and takes a stale one", () => {
    const { repo, worktree, run } = scenario("sweep-locked");
    deleteRemote(repo, "feat");
    const lock = join(repo, ".git", "pdstack", "sweep.lock");
    mkdirSync(join(repo, ".git", "pdstack"));
    writeFileSync(lock, "1");
    const blocked = run(repo, ["--merged"]);
    assert.equal(blocked.status, 0, blocked.stderr);
    assert.match(blocked.stderr, /another sweep is running/);
    assert.ok(existsSync(worktree), "nothing removed");
    const old = new Date(Date.now() - 31 * 60_000);
    utimesSync(lock, old, old);
    const stale = run(repo, ["--merged"]);
    assert.equal(stale.status, 0, stale.stderr);
    assert.ok(!existsSync(worktree), "merged worktree removed");
  });

  test("--merged keeps the worktree records of a worktree whose folder moved", () => {
    const setup = scenario("sweep-moved");
    const wip = branchWithWorktree(setup.repo, setup.dir, "wip");
    commitIn(wip, "wip.txt");
    const moved = join(setup.dir, "moved-wip");
    execFileSync("mv", [wip, moved]);
    const record = join(setup.repo, ".git", "worktrees", "wip");
    assert.ok(existsSync(record));
    sweepKeeps(setup, "feat", setup.worktree);
    assert.ok(existsSync(join(record, "HEAD")), "worktree record kept");
    git(setup.repo, "worktree", "repair", moved);
    assert.match(git(moved, "log", "-1", "--format=%s"), /^wip\.txt$/);
  });

  test("--merged keeps a branch that tracks trunk and was pushed under its own name to a fork", () => {
    const setup = scenario("sweep-tracks-main");
    const fork = join(setup.dir, "fork.git");
    git(setup.dir, "clone", "--quiet", "--bare", setup.parent, fork);
    git(setup.repo, "remote", "add", "myfork", fork);
    const path = join(setup.dir, "worktrees", "topic");
    git(setup.repo, "worktree", "add", "--quiet", "--track", "-b", "topic", path, "origin/main");
    const tip = commitIn(path, "topic.txt");
    git(path, "push", "--quiet", "myfork", "topic");
    setup.listPrs({ topic: [{ number: 9, state: "MERGED", isDraft: false, headRefName: "topic", headRefOid: tip }] });
    sweepKeeps(setup, "topic", path, { remote: false });
    assert.notEqual(git(setup.repo, "ls-remote", "--heads", "myfork", "topic"), "", "fork copy left as it was");
  });

  test("--merged ends a hung remote or forge call at its timeout, cleans the rest, and releases the lock", () => {
    const setup = scenario("sweep-hang");
    deleteRemote(setup.repo, "feat");
    writeFileSync(join(setup.bin, "git-remote-slow"), "#!/bin/sh\nsleep 20\n");
    chmodSync(join(setup.bin, "git-remote-slow"), 0o755);
    git(setup.repo, "remote", "add", "mirror", "slow::nowhere");
    git(setup.repo, "branch", "mirrored", "main");
    git(setup.repo, "config", "branch.mirrored.remote", "mirror");
    git(setup.repo, "config", "branch.mirrored.merge", "refs/heads/mirrored");
    const slow = branchWithWorktree(setup.repo, setup.dir, "slow-pr");
    commitIn(slow, "slow.txt");
    git(slow, "push", "--quiet", "-u", "origin", "slow-pr");
    deleteRemote(setup.repo, "slow-pr");
    setup.listPrs({ feat: [{ number: 7, state: "MERGED", isDraft: false, headRefName: "feat", headRefOid: setup.head }], "slow-pr": "hang" });
    const started = Date.now();
    const result = setup.run(setup.repo, ["--merged"], { PDSTACK_SWEEP_TIMEOUT_MS: "1500" });
    assert.ok(Date.now() - started < 30_000, "the sweep did not wait for the hung calls");
    assert.equal(result.status, 0, JSON.stringify(result.report) + result.stderr);
    assert.match(result.stderr, /skipped slow-pr/);
    assert.deepEqual(result.report.reports.map((report) => report.pr), [7]);
    assert.deepEqual(result.report.checked.map(({ branch }) => branch), ["feat"]);
    assert.ok(!existsSync(setup.worktree), "merged worktree removed");
    assert.ok(existsSync(slow), "worktree of the hung lookup kept");
    assert.notEqual(git(setup.repo, "branch", "--list", "mirrored"), "", "branch of the hung remote kept");
    assert.ok(!existsSync(join(setup.repo, ".git", "pdstack", "sweep.lock")), "lock released");
  });

  test("--merged looks up an unmatched branch again only after its tip moves", () => {
    const setup = scenario("sweep-cache");
    const docs = branchWithWorktree(setup.repo, setup.dir, "docs");
    commitIn(docs, "docs.txt");
    git(docs, "push", "--quiet", "-u", "origin", "docs");
    deleteRemote(setup.repo, "docs");
    const lookups = () => setup.ghCalls(/^pr list .*--head docs\b/);
    sweepKeeps(setup, "docs", docs, { remote: false });
    assert.equal(lookups(), 1);
    sweepKeeps(setup, "docs", docs, { remote: false });
    assert.equal(lookups(), 1, "an unchanged tip with no merged PR is not looked up again");
    commitIn(docs, "more.txt");
    sweepKeeps(setup, "docs", docs, { remote: false });
    assert.equal(lookups(), 2, "a moved tip is looked up");
  });

  const realGit = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  const recordGit = ({ bin }, { atFirstMergeBase = "" } = {}) => {
    const window = join(bin, "window.sh");
    const ran = `${window}.ran`;
    writeFileSync(window, atFirstMergeBase);
    writeFileSync(join(bin, "git"), `#!/bin/sh
echo "$*" >> ${JSON.stringify(join(bin, "git.log"))}
if [ "$1" = merge-base ] && [ -f ${JSON.stringify(window)} ]; then mv ${JSON.stringify(window)} ${JSON.stringify(ran)}; sh ${JSON.stringify(ran)}; fi
exec ${JSON.stringify(realGit)} "$@"
`);
    chmodSync(join(bin, "git"), 0o755);
    return {
      calls: () => readFileSync(join(bin, "git.log"), "utf8").split("\n").filter(Boolean),
      ran: () => existsSync(ran),
    };
  };
  const sh = (value) => `'${value.replaceAll("'", "'\\''")}'`;

  for (const [mode, args] of [["a sweep", ["--merged"]], ["a cleanup of one PR", ["7"]]]) {
    test(`${mode} keeps a file that another session writes in the worktree during the cleanup`, () => {
      const setup = scenario(`race-file-${args[0].replace(/\W/g, "")}`);
      deleteRemote(setup.repo, "feat");
      const window = recordGit(setup, { atFirstMergeBase: `echo work > ${sh(join(setup.worktree, "notes.md"))}\n` });
      const result = setup.run(setup.repo, args);
      assert.ok(window.ran(), "the other session ran during the cleanup");
      assert.equal(result.status, 1, JSON.stringify(result.report) + result.stderr);
      assert.deepEqual((result.report.reports?.[0] ?? result.report).held, [
        { target: setup.worktree, reason: "worktree changed during the cleanup; run again" },
        { target: "feat", reason: "a held worktree still holds the local branch" },
      ]);
      assert.equal(readFileSync(join(setup.worktree, "notes.md"), "utf8"), "work\n", "file kept");
      assert.equal(git(setup.repo, "rev-parse", "feat"), setup.head, "branch kept");
    });

    test(`${mode} keeps a commit that another session makes in the worktree during the cleanup`, () => {
      const setup = scenario(`race-commit-${args[0].replace(/\W/g, "")}`);
      deleteRemote(setup.repo, "feat");
      const tree = sh(setup.worktree);
      const window = recordGit(setup, { atFirstMergeBase: `echo work > ${tree}/notes.md && ${sh(realGit)} -C ${tree} add notes.md && ${sh(realGit)} -C ${tree} commit --quiet -m notes\n` });
      const result = setup.run(setup.repo, args);
      assert.ok(window.ran(), "the other session ran during the cleanup");
      assert.equal(result.status, 1, JSON.stringify(result.report) + result.stderr);
      assert.ok(existsSync(join(setup.worktree, "notes.md")), "worktree kept");
      assert.equal(git(setup.repo, "log", "-1", "--format=%s", "feat"), "notes", "branch kept with the new commit");
    });

    test(`${mode} keeps the Xcode DerivedData of a worktree that changes during the cleanup`, () => {
      const setup = scenario(`race-xcode-${args[0].replace(/\W/g, "")}`);
      deleteRemote(setup.repo, "feat");
      const derivedData = join(setup.dir, "DerivedData");
      const folder = join(derivedData, "App-abc");
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "info.plist"), `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>WorkspacePath</key><string>${join(setup.worktree, "App.xcodeproj")}</string></dict></plist>
`);
      writeFileSync(join(setup.bin, "defaults"), `#!/bin/sh\necho ${sh(derivedData)}\n`);
      chmodSync(join(setup.bin, "defaults"), 0o755);
      const window = recordGit(setup, { atFirstMergeBase: `echo work > ${sh(join(setup.worktree, "notes.md"))}\n` });
      const result = setup.run(setup.repo, args);
      assert.ok(window.ran(), "the other session ran during the cleanup");
      assert.equal(result.status, 1, JSON.stringify(result.report) + result.stderr);
      assert.ok(existsSync(setup.worktree), "worktree kept");
      assert.ok(existsSync(folder), "DerivedData kept");
    });

    test(`${mode} keeps a merged branch that a moved worktree still has checked out`, () => {
      const setup = scenario(`moved-${args[0].replace(/\W/g, "")}`);
      deleteRemote(setup.repo, "feat");
      const moved = join(setup.dir, "moved-feat");
      renameSync(setup.worktree, moved);
      const result = setup.run(setup.repo, args);
      assert.equal(result.status, 1, JSON.stringify(result.report) + result.stderr);
      assert.deepEqual((result.report.reports?.[0] ?? result.report).held.map(({ target }) => target), ["feat"]);
      assert.equal(git(setup.repo, "rev-parse", "feat"), setup.head, "branch kept");
      assert.equal(git(moved, "symbolic-ref", "HEAD"), "refs/heads/feat");
    });

    test(`${mode} keeps a merged branch that a worktree is rebasing`, () => {
      const setup = scenario(`rebasing-${args[0].replace(/\W/g, "")}`);
      deleteRemote(setup.repo, "feat");
      git(setup.worktree, "-c", "sequence.editor=sed -i.bak s/^pick/edit/", "rebase", "--quiet", "-i", "HEAD~1");
      writeFileSync(join(setup.worktree, "b.txt"), "b, edited during the rebase\n");
      const result = setup.run(setup.repo, args);
      assert.equal(result.status, 1, JSON.stringify(result.report) + result.stderr);
      assert.deepEqual((result.report.reports?.[0] ?? result.report).held.map(({ target }) => target), ["feat"]);
      assert.equal(git(setup.repo, "rev-parse", "feat"), setup.head, "branch kept");
      git(setup.worktree, "add", "b.txt");
      git(setup.worktree, "-c", "core.editor=true", "rebase", "--continue");
      assert.equal(git(setup.worktree, "symbolic-ref", "HEAD"), "refs/heads/feat");
      assert.equal(readFileSync(join(setup.worktree, "b.txt"), "utf8"), "b, edited during the rebase\n");
      assert.equal(git(setup.repo, "rev-parse", "feat"), git(setup.worktree, "rev-parse", "HEAD"), "rebase finished on the branch");
    });
  }

  test("keeps a branch whose tip another session moves during the cleanup", () => {
    const setup = scenario("race-tip");
    deleteRemote(setup.repo, "feat");
    git(setup.repo, "worktree", "remove", setup.worktree);
    const later = commitIn(branchWithWorktree(setup.repo, setup.dir, "side"), "later.txt");
    const window = recordGit(setup, { atFirstMergeBase: `${sh(realGit)} -C ${sh(setup.repo)} branch --force feat ${later}\n` });
    const result = setup.run(setup.repo, ["--merged"]);
    assert.ok(window.ran(), "the other session ran during the cleanup");
    assert.equal(result.status, 1, JSON.stringify(result.report) + result.stderr);
    assert.deepEqual(result.report.reports[0].held.map(({ target }) => target), ["feat"]);
    assert.match(result.report.reports[0].held[0].reason, /^delete-local-branch failed: /);
    assert.equal(git(setup.repo, "rev-parse", "feat"), later, "moved branch kept");
  });

  test("--merged asks the remote for its branches once and skips the per-PR lookup", () => {
    const setup = scenario("sweep-ls-remote");
    deleteRemote(setup.repo, "feat");
    const { calls } = recordGit(setup);
    const result = setup.run(setup.repo, ["--merged"]);
    assert.equal(result.status, 0, JSON.stringify(result.report) + result.stderr);
    assert.ok(!existsSync(setup.worktree), "merged worktree removed");
    assert.deepEqual(calls().filter((call) => call.startsWith("ls-remote")), ["ls-remote --heads origin"]);
  });

  test("--merged treats a non-positive or fractional timeout as the default", () => {
    for (const value of ["-1", "1.5"]) {
      const setup = scenario(`sweep-timeout${value.replace(/\W/g, "")}`);
      deleteRemote(setup.repo, "feat");
      const result = setup.run(setup.repo, ["--merged"], { PDSTACK_SWEEP_TIMEOUT_MS: value });
      assert.equal(result.status, 0, JSON.stringify(result.report) + result.stderr);
      assert.ok(!existsSync(setup.worktree), `merged worktree removed with a timeout of ${value}`);
    }
  });

  test("--merged reads a sweep.json of the wrong shape as no earlier result", () => {
    const shapes = {
      "checked-object": { at: "x", reports: [], checked: {} },
      "checked-null": { at: "x", reports: [], checked: [null] },
    };
    for (const [name, saved] of Object.entries(shapes)) {
      const setup = scenario(`sweep-shape-${name}`);
      deleteRemote(setup.repo, "feat");
      mkdirSync(join(setup.repo, ".git", "pdstack"));
      writeFileSync(join(setup.repo, ".git", "pdstack", "sweep.json"), JSON.stringify(saved));
      const result = setup.run(setup.repo, ["--merged"]);
      assert.equal(result.status, 0, `${name}: ${result.stderr}`);
      assert.ok(!existsSync(setup.worktree), `${name}: merged worktree removed`);
    }
  });
});
