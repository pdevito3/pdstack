#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { USER, dockerAvailable, start, stop } from "./server.mjs";

const args = process.argv.slice(2);
if (args.some((a) => a !== "--keep")) {
  console.error("usage: node live.mjs [--keep]");
  process.exit(2);
}
if (process.env.NODE_TEST_CONTEXT) {
  console.log("skip: run node live.mjs directly, not under node --test");
  process.exit(0);
}
if (!dockerAvailable()) {
  console.log("skip: docker compose is not available");
  process.exit(0);
}

const FORGE = fileURLToPath(new URL("../../forge.mjs", import.meta.url));
const SKILLS = fileURLToPath(new URL("../../../../skills/", import.meta.url));
const WORKFLOW = `on: [pull_request]
jobs:
  lint:
    runs-on: debian
    steps:
      - run: echo lint ok
  test:
    runs-on: debian
    steps:
      - run: |
          echo "assert failed: expected 2 got 3"
          exit 1
`;

let failures = 0;
async function check(label, body) {
  try {
    await body();
    console.log(`PASS ${label}`);
  } catch (error) {
    failures++;
    console.log(`FAIL ${label}\n  ${String(error.message).split("\n").join("\n  ")}`);
  }
}

function session(server, port) {
  const root = mkdtempSync(join(tmpdir(), `forgejo-live-${port}-`));
  mkdirSync(join(root, ".agents"));
  writeFileSync(join(root, ".agents", "pdstack.json"), JSON.stringify({ forge: { type: "forgejo", host: `localhost:${port}` } }));
  const env = { ...process.env, HOME: root, FORGEJO_TOKEN: server.token, FORGEJO_TOKEN_HOST: `localhost:${port}`, GIT_CONFIG_NOSYSTEM: "1" };
  const api = async (method, path, body) => {
    const response = await fetch(`${server.web}/api/v1${path}`, { method, headers: { authorization: `token ${server.token}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };
  const node = (script, argv, cwd) => {
    const result = spawnSync(process.execPath, [script, ...argv], { cwd, env, encoding: "utf8" });
    return { out: result.stdout, err: result.stderr, status: result.status };
  };
  const forge = (cwd, ...argv) => node(FORGE, argv, cwd);
  const json = (cwd, ...argv) => {
    const { out, status } = forge(cwd, ...argv, "--json");
    assert.equal(status, 0, `forge ${argv.join(" ")}:\n${out}`);
    return JSON.parse(out);
  };
  async function repository(name) {
    await api("POST", "/user/repos", { name, auto_init: true, default_branch: "main" });
    await api("PATCH", `/repos/${USER}/${name}`, { has_actions: true });
    const dir = join(root, name);
    execFileSync("git", ["-c", `http.extraHeader=Authorization: token ${server.token}`, "clone", "-q", `${server.web}/${USER}/${name}.git`, dir], { env });
    const git = (...a) => execFileSync("git", ["-C", dir, ...a], { env, encoding: "utf8" }).trim();
    git("config", "http.extraHeader", `Authorization: token ${server.token}`);
    git("config", "user.name", USER);
    git("config", "user.email", `${USER}@example.com`);
    return { dir, git };
  }
  function branchWorktree({ dir, git }, branch, files) {
    const tree = `${dir}-${branch.replace("/", "-")}`;
    git("worktree", "add", "-q", "-b", branch, tree, "origin/main");
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(join(tree, path, ".."), { recursive: true });
      writeFileSync(join(tree, path), text);
    }
    const wgit = (...a) => execFileSync("git", ["-C", tree, ...a], { env, encoding: "utf8" }).trim();
    wgit("add", ".");
    wgit("commit", "-qm", `add ${branch}`);
    wgit("push", "-q", "-u", "origin", branch);
    return { tree, sha: wgit("rev-parse", "HEAD") };
  }
  return { root, api, forge, json, node, repository, branchWorktree };
}

async function live17(server) {
  const s = session(server, 3017);
  const repo = await s.repository("live");
  const { tree, sha } = s.branchWorktree(repo, "feat/live", { "live.txt": "live\n", ".forgejo/workflows/ci.yml": WORKFLOW });
  let number;

  await check("v17 forge pr create opens the PR from the worktree's branch", () => {
    writeFileSync(join(s.root, "body.md"), "Adds live.txt.\n");
    const created = s.json(tree, "pr", "create", "--title", "Add live", "--body-file", join(s.root, "body.md"));
    assert.equal(created.created, true);
    number = created.number;
    assert.equal(s.json(tree, "pr", "create", "--title", "Add live", "--body-file", join(s.root, "body.md")).created, false);
  });
  await check("v17 forge pr comment and pr comments --author @me", () => {
    s.json(tree, "pr", "comment", String(number), "--body", "review-gate: passed");
    const { comments } = s.json(tree, "pr", "comments", String(number), "--author", "@me");
    assert.deepEqual(comments.map((c) => c.body), ["review-gate: passed"]);
  });
  await check("v17 forge pr view reads state, head, and base", () => {
    const pr = s.json(tree, "pr", "view", String(number));
    assert.equal(pr.state, "open");
    assert.equal(pr.head.sha, sha);
    assert.equal(pr.base.ref, "main");
    assert.equal(s.json(tree, "pr", "view").number, number);
  });
  await check("v17 forge pr checks reads a posted commit status and the Actions jobs, and --logs prints the failed job's log", async () => {
    await s.api("POST", `/repos/${USER}/live/statuses/${sha}`, { state: "success", context: "ci/live", target_url: "https://ci.example.com/1" });
    let checks;
    for (let i = 0; i < 60; i++) {
      ({ checks } = s.json(tree, "pr", "checks", String(number)));
      if (checks.length >= 3 && checks.every((c) => c.bucket !== "pending")) break;
      await delay(2000);
    }
    assert.deepEqual(checks.map((c) => `${c.name}=${c.bucket}`).sort(), ["ci/live=pass", "lint (pull_request)=pass", "test (pull_request)=fail"]);
    assert.match(s.forge(tree, "pr", "checks", String(number)).out, new RegExp(`forge pr checks ${number} --logs`));
    const { out, status } = s.forge(tree, "pr", "checks", String(number), "--logs");
    assert.equal(status, 0, out);
    assert.match(out, /^assert failed: expected 2 got 3$/m);
  });
  await check("v17 forge pr merge --head <stale> is refused with HEAD_MOVED and the PR stays open", () => {
    const { out, status } = s.forge(tree, "pr", "merge", String(number), "--squash", "--head", "0".repeat(40));
    assert.equal(status, 1);
    assert.match(out, /code: HEAD_MOVED/);
    assert.equal(s.json(tree, "pr", "view", String(number)).state, "open");
  });
  await check("v17 forge pr auto and pr cancel-auto are refused, since Forgejo schedules an auto-merge for a stale head, and cancel-auto points to pr landing", () => {
    const { out, status } = s.forge(tree, "pr", "auto", String(number), "--squash", "--head", sha);
    assert.equal(status, 1);
    assert.match(out, /no autoMergeHeadGuard/);
    const cancel = s.forge(tree, "pr", "cancel-auto", String(number));
    assert.equal(cancel.status, 1);
    assert.match(cancel.out, /forge pr landing cancel-pending --record <file>/);
  });
  await check("v17 forge pr landing sees an auto-merge scheduled outside forge, and cancel-pending cancels it", async () => {
    // On an unprotected branch Forgejo merges a scheduled PR as soon as its patch recheck ends, so hold it on a status nobody posts.
    await s.api("POST", `/repos/${USER}/live/branch_protections`, { rule_name: "main", enable_status_check: true, status_check_contexts: ["live/hold"] });
    try {
      for (let i = 0; ; i++) {
        try {
          await s.api("POST", `/repos/${USER}/live/pulls/${number}/merge`, { Do: "squash", head_commit_id: sha, merge_when_checks_succeed: true });
          break;
        } catch (error) {
          if (i >= 30 || !/try again later/.test(error.message)) throw error;
          await delay(1000);
        }
      }
      const inspected = s.forge(tree, "pr", "landing", String(number));
      assert.equal(inspected.status, 0, inspected.out + inspected.err);
      assert.equal(JSON.parse(inspected.out).record.pending.autoMerge, true);
      writeFileSync(join(s.root, "record.json"), inspected.out);
      const cancelled = s.forge(tree, "pr", "landing", "cancel-pending", "--record", join(s.root, "record.json"));
      assert.equal(cancelled.status, 0, cancelled.out + cancelled.err);
      assert.equal(JSON.parse(cancelled.out).kind, "cancelled");
      assert.equal(JSON.parse(s.forge(tree, "pr", "landing", String(number)).out).record.pending.autoMerge, false);
    } finally {
      await s.api("DELETE", `/repos/${USER}/live/pulls/${number}/merge`).catch((error) => {
        if (!/: 404 /.test(error.message)) throw error;
      });
      await s.api("DELETE", `/repos/${USER}/live/branch_protections/main`);
    }
  });
  await check("v17 forge pr watch is refused with the polling fallback", () => {
    const { out, status } = s.forge(tree, "pr", "watch", String(number));
    assert.equal(status, 1);
    assert.match(out, /forgejo cannot pr watch/);
  });
  await check("v17 forge pr evidence uploads an image and writes the marked body section once, across two runs, and keeps only the linked upload", async () => {
    writeFileSync(join(s.root, "report.md"), "Ran the live suite.\n");
    writeFileSync(join(s.root, "shot.png"), Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"));
    for (let run = 0; run < 2; run++) assert.equal(s.json(tree, "pr", "evidence", String(number), join(s.root, "report.md"), join(s.root, "shot.png")).published, "body");
    const body = (await s.api("GET", `/repos/${USER}/live/pulls/${number}`)).body;
    assert.equal(body.split("<!-- forge:evidence -->").length, 2);
    assert.match(body, /^Adds live\.txt\./);
    assert.match(body, /!\[shot\.png\]\(http:\/\/localhost:3017\/attachments\/[\w-]+\)/);
    const image = await fetch(/\((http:\/\/localhost:3017\/attachments\/[\w-]+)\)/.exec(body)[1]);
    assert.equal(image.status, 200);
    const assets = await s.api("GET", `/repos/${USER}/live/issues/${number}/assets`);
    assert.deepEqual(assets.map((a) => a.browser_download_url), [/\((http:\/\/localhost:3017\/attachments\/[\w-]+)\)/.exec(body)[1]]);
  });
  let mergeCommit;
  await check("v17 forge pr merge with the right head merges, and a repeat is already merged", () => {
    const merged = s.json(tree, "pr", "merge", String(number), "--squash", "--head", sha);
    assert.equal(merged.status, "merged");
    assert.equal(merged.already, false);
    assert.equal(s.json(tree, "pr", "merge", String(number), "--squash", "--head", sha).already, true);
    mergeCommit = s.json(tree, "pr", "view", String(number)).mergeCommit;
    assert.match(mergeCommit, /^[0-9a-f]{40}$/);
  });
  await check("v17 forge issue create and issue depend add a blocker once", () => {
    const blocked = s.json(repo.dir, "issue", "create", "--title", "Blocked", "--body", "Waits.").number;
    const blocker = s.json(repo.dir, "issue", "create", "--title", "Blocker", "--body", "First.").number;
    for (let run = 0; run < 2; run++) assert.deepEqual(s.json(repo.dir, "issue", "depend", String(blocked), "--blocked-by", String(blocker)).blockers.map((b) => b.number), [blocker]);
    assert.equal(s.json(repo.dir, "issue", "view", String(blocked)).title, "Blocked");
    for (let run = 0; run < 2; run++) {
      const { out, status } = s.forge(repo.dir, "issue", "close", String(blocked), "--comment", "done");
      assert.equal(status, 1, out);
      assert.match(out, new RegExp(`code: DEPENDENCIES_OPEN[\\s\\S]*forge issue depend ${blocked}`));
    }
    const view = s.json(repo.dir, "issue", "view", String(blocked));
    assert.deepEqual([view.state, view.comments.length], ["open", 0]);
  });
  await check("v17 forge repo view names the repository and the default branch", () => {
    const view = s.json(repo.dir, "repo", "view");
    assert.equal(view.repo, "localhost:3017/forge/live");
    assert.equal(view.defaultBranch, "main");
  });
  await check("v17 forge repo rules reads branch protection: required checks, up-to-date rule, reviews, merge queue off; its help merges directly", async () => {
    assert.equal(s.json(repo.dir, "repo", "rules").enforced, "no");
    await s.api("POST", `/repos/${USER}/live/branch_protections`, { rule_name: "main", enable_status_check: true, status_check_contexts: ["ci/*"], block_on_outdated_branch: true, required_approvals: 1 });
    const rules = s.json(repo.dir, "repo", "rules");
    assert.deepEqual([rules.enforced, rules.requiredChecks, rules.strict, rules.reviews, rules.mergeQueue], ["yes", ["ci/*"], true, 1, false]);
    const { out } = s.forge(repo.dir, "repo", "rules");
    assert.doesNotMatch(out, /pr auto/);
    assert.match(out, /then merge with forge pr merge <number> --squash --head <verified-head>/);
  });
  await check("v17 post-merge-cleanup removes the worktree and both branches, and fast-forwards main", () => {
    const { out, err, status } = s.node(join(SKILLS, "pdmode/scripts/post-merge-cleanup.mjs"), [String(number)], repo.dir);
    assert.equal(status, 0, out + err);
    assert.equal(existsSync(tree), false);
    const git = (...a) => execFileSync("git", ["-C", repo.dir, ...a], { encoding: "utf8" }).trim();
    assert.equal(git("branch", "--list", "feat/live"), "");
    assert.equal(git("ls-remote", "--heads", "origin", "feat/live"), "");
    assert.equal(git("rev-parse", "main"), mergeCommit);
  });
}

async function live15(server) {
  const s = session(server, 3015);
  const repo = await s.repository("live");
  const { tree, sha } = s.branchWorktree(repo, "feat/read", { "read.txt": "read\n" });
  const pr = await s.api("POST", `/repos/${USER}/live/pulls`, { title: "Add read", body: "Reads.", base: "main", head: "feat/read" });
  await s.api("POST", `/repos/${USER}/live/statuses/${sha}`, { state: "failure", context: "ci/read", target_url: "https://ci.example.com/2" });
  await s.api("POST", `/repos/${USER}/live/issues/${pr.number}/comments`, { body: "a comment" });
  const blocked = await s.api("POST", `/repos/${USER}/live/issues`, { title: "Blocked", body: "Waits." });
  const blocker = await s.api("POST", `/repos/${USER}/live/issues`, { title: "Blocker", body: "First." });
  await s.api("POST", `/repos/${USER}/live/issues/${blocked.number}/dependencies`, { owner: USER, repo: "live", index: blocker.number });
  const n = String(pr.number);

  await check("v15 bare forge shows ciLogs false and the target repository", () => {
    const home = s.json(tree);
    assert.equal(home.capabilities.ciLogs, false);
    assert.equal(home.forge.repo, "localhost:3015/forge/live");
  });
  await check("v15 forge pr view, pr list, pr diff, pr comments", () => {
    const view = s.json(tree, "pr", "view", n);
    assert.deepEqual([view.state, view.head.sha, view.checks.length], ["open", sha, 1]);
    assert.equal(s.json(tree, "pr", "view").number, pr.number);
    assert.deepEqual(s.json(tree, "pr", "list").prs.map((p) => p.number), [pr.number]);
    assert.deepEqual(s.json(tree, "pr", "list", "--head", "nope").prs, []);
    assert.deepEqual(s.json(tree, "pr", "diff", n).files.map((f) => f.path), ["read.txt"]);
    assert.equal(s.json(tree, "pr", "comments", n).comments.length, 1);
  });
  await check("v15 forge pr checks reads the commit status, hints no --logs, and --logs is refused because 15 has no job log API", () => {
    assert.deepEqual(s.json(tree, "pr", "checks", n).checks.map((c) => `${c.name}=${c.bucket}`), ["ci/read=fail"]);
    for (const full of [[], ["--full"]]) {
      const text = s.forge(tree, "pr", "checks", n, ...full).out;
      assert.doesNotMatch(text, /--logs/);
      assert.match(text, new RegExp(`Open the failing check's link from forge pr checks ${n} --full`));
    }
    const { out, status } = s.forge(tree, "pr", "checks", n, "--logs");
    assert.equal(status, 1);
    assert.match(out, /forgejo 15 cannot pr checks --logs/);
  });
  await check("v15 forge issue view, issue list, issue depend, and a blocked issue close posts no comment", () => {
    assert.equal(s.json(tree, "issue", "view", String(blocked.number)).title, "Blocked");
    assert.equal(s.json(tree, "issue", "list").issues.length, 2);
    assert.deepEqual(s.json(tree, "issue", "depend", String(blocked.number)).blockers.map((b) => b.number), [blocker.number]);
    const { out, status } = s.forge(tree, "issue", "close", String(blocked.number), "--comment", "done");
    assert.equal(status, 1, out);
    assert.match(out, /code: DEPENDENCIES_OPEN/);
    assert.equal(s.json(tree, "issue", "view", String(blocked.number)).comments.length, 0);
  });
  await check("v15 forge repo view, repo rules, repo default-branch, repo whoami", () => {
    assert.equal(s.json(tree, "repo", "view").repo, "localhost:3015/forge/live");
    assert.equal(s.json(tree, "repo", "rules").enforced, "no");
    assert.equal(s.json(tree, "repo", "default-branch"), "main");
    assert.equal(s.json(tree, "repo", "whoami"), USER);
  });
  await check("v15 forge pr landing inspects the PR", () => {
    const { out, status } = s.forge(tree, "pr", "landing", n);
    assert.equal(status, 0, out);
    assert.equal(JSON.parse(out).record.pending.autoMerge, false);
  });
}

try {
  const servers = start();
  await live17(servers.forgejo17);
  await live15(servers.forgejo15);
} finally {
  if (!args.includes("--keep")) stop();
}
console.log(failures ? `${failures} FAIL` : "all PASS");
process.exitCode = failures ? 1 : 0;
