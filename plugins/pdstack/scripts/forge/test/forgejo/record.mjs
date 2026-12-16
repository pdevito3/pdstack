#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { USER, dockerAvailable, start, stop } from "./server.mjs";

if (process.env.NODE_TEST_CONTEXT) {
  console.log("skip: run node record.mjs directly, not under node --test");
  process.exit(0);
}
if (!dockerAvailable()) {
  console.error("record.mjs needs docker compose");
  process.exit(2);
}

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
          echo "running tests"
          echo "assert failed: expected 2 got 3"
          exit 1
`;

function client({ web, token }) {
  async function call(method, path, body, { raw = false, form } = {}) {
    const response = await fetch(`${web}/api/v1${path}`, {
      method,
      headers: { authorization: `token ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
      body: form ?? (body ? JSON.stringify(body) : undefined),
    });
    const text = await response.text();
    let parsed = text;
    if (!raw) {
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {}
    }
    return { status: response.status, body: parsed };
  }
  return call;
}

function checkout(server, repo) {
  const dir = mkdtempSync(join(tmpdir(), "forgejo-record-"));
  const header = `http.extraHeader=Authorization: token ${server.token}`;
  execFileSync("git", ["-c", header, "clone", "-q", `${server.web}/${USER}/${repo}.git`, dir]);
  const git = (...args) => execFileSync("git", ["-C", dir, "-c", header, "-c", "user.name=forge", "-c", "user.email=forge@example.com", ...args], { encoding: "utf8" }).trim();
  return { dir, git };
}

function commitFile({ dir, git }, branch, files) {
  git("checkout", "-q", "-B", branch, "origin/main");
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  git("add", ".");
  git("commit", "-qm", `add ${branch}`);
  git("push", "-q", "origin", branch);
  return git("rev-parse", "HEAD");
}

async function record17(server) {
  const call = client(server);
  const out = {};
  const keep = async (name, method, path, body, options) => (out[name] = await call(method, path, body, options));
  const repo = "fixture";
  const at = `/repos/${USER}/${repo}`;
  await call("POST", "/user/repos", { name: repo, auto_init: true, default_branch: "main" });
  await call("PATCH", at, { has_actions: true });
  await keep("version", "GET", "/version");
  await keep("user", "GET", "/user");
  await keep("repo", "GET", at);
  await keep("label.create", "POST", `${at}/labels`, { name: "bug", color: "#d73a4a" });
  await keep("labels", "GET", `${at}/labels?limit=50&page=1`);

  const work = checkout(server, repo);
  const sha = commitFile(work, "feat/one", { "one.txt": "one\n", ".forgejo/workflows/ci.yml": WORKFLOW });
  await keep("pull.create", "POST", `${at}/pulls`, { title: "Add one", body: "Adds one.", base: "main", head: "feat/one" });
  await keep("pull.create.conflict", "POST", `${at}/pulls`, { title: "Add one", body: "Adds one.", base: "main", head: "feat/one" });
  await keep("status.create", "POST", `${at}/statuses/${sha}`, { state: "success", context: "ci/manual", target_url: "https://ci.example.com/build/1" });
  for (let i = 0; i < 60; i++) {
    const { body } = await call("GET", `${at}/commits/${sha}/status?limit=50&page=1`);
    if (body.statuses.length >= 3 && body.statuses.every((s) => s.status !== "pending")) break;
    await delay(2000);
  }
  await keep("status", "GET", `${at}/commits/${sha}/status?limit=50&page=1`);
  const runs = await keep("actions.runs", "GET", `${at}/actions/runs?head_sha=${sha}&limit=50`);
  const run = runs.body.workflow_runs[0];
  const jobs = await keep("actions.jobs", "GET", `${at}/actions/runs/${run.id}/jobs`);
  const failed = jobs.body.find((j) => j.status === "failure");
  await keep("actions.log", "GET", `${at}/actions/jobs/${failed.id}/logs`, undefined, { raw: true });

  await keep("review.create", "POST", `${at}/pulls/1/reviews`, { event: "COMMENT", body: "", comments: [{ path: "one.txt", new_position: 1, body: "Name this one." }] });
  await keep("reviews", "GET", `${at}/pulls/1/reviews?limit=50&page=1`);
  await keep("review.comments", "GET", `${at}/pulls/1/reviews/${out["review.create"].body.id}/comments`);
  await keep("comment.create", "POST", `${at}/issues/1/comments`, { body: "review-gate: passed" });
  await keep("comments", "GET", `${at}/issues/1/comments?limit=50&page=1`);
  await keep("files", "GET", `${at}/pulls/1/files?limit=50&page=1`);
  await keep("diff", "GET", `${at}/pulls/1.diff`, undefined, { raw: true });
  const form = new FormData();
  form.append("attachment", new Blob([Buffer.from("89504e470d0a1a0a", "hex")]), "shot.png");
  await keep("asset.create", "POST", `${at}/issues/1/assets`, undefined, { form });
  const html = new FormData();
  html.append("attachment", new Blob(["<html></html>"]), "report.html");
  await keep("asset.refused", "POST", `${at}/issues/1/assets`, undefined, { form: html });

  await keep("merge.stale", "POST", `${at}/pulls/1/merge`, { Do: "squash", head_commit_id: "0".repeat(40) });
  await keep("merge.auto", "POST", `${at}/pulls/1/merge`, { Do: "squash", head_commit_id: sha, merge_when_checks_succeed: true });
  await keep("timeline.scheduled", "GET", `${at}/issues/1/timeline?limit=50&page=1`);
  await keep("merge.cancel", "DELETE", `${at}/pulls/1/merge`);
  await keep("merge.cancel.none", "DELETE", `${at}/pulls/1/merge`);
  await keep("pull.open", "GET", `${at}/pulls/1`);

  const two = commitFile(work, "feat/two", { "two.txt": "two\n" });
  await keep("pull.draft", "POST", `${at}/pulls`, { title: "WIP: Add two", body: "Adds two.", base: "main", head: "feat/two" });
  await keep("merge.draft", "POST", `${at}/pulls/2/merge`, { Do: "squash", head_commit_id: two });
  await call("PATCH", `${at}/pulls/2`, { title: "Add two" });
  for (let i = 0; i < 30 && (await call("POST", `${at}/pulls/2/merge`, { Do: "squash", head_commit_id: two })).status === 405; i++) await delay(1000);
  await keep("pull.merged", "GET", `${at}/pulls/2`);
  await keep("merge.again", "POST", `${at}/pulls/2/merge`, { Do: "squash", head_commit_id: two });
  await keep("pulls", "GET", `${at}/pulls?state=all&limit=50&page=1`);

  await keep("issue.create", "POST", `${at}/issues`, { title: "Blocked work", body: "Waits on the blocker.", labels: [out["label.create"].body.id] });
  await keep("issue.blocker", "POST", `${at}/issues`, { title: "Blocker", body: "Goes first." });
  const blocked = out["issue.create"].body.number;
  await keep("dependency.create", "POST", `${at}/issues/${blocked}/dependencies`, { owner: USER, repo, index: out["issue.blocker"].body.number });
  await keep("dependency.again", "POST", `${at}/issues/${blocked}/dependencies`, { owner: USER, repo, index: out["issue.blocker"].body.number });
  await keep("dependencies", "GET", `${at}/issues/${blocked}/dependencies?limit=50&page=1`);
  await keep("issue", "GET", `${at}/issues/${blocked}`);
  await keep("issues", "GET", `${at}/issues?type=issues&state=open&limit=50&page=1`);

  await keep("branch.unprotected", "GET", `${at}/branches/main`);
  await keep("protection.create", "POST", `${at}/branch_protections`, { rule_name: "main", enable_status_check: true, status_check_contexts: ["ci/*"], block_on_outdated_branch: true, required_approvals: 1 });
  await keep("branch.protected", "GET", `${at}/branches/main`);
  await keep("protection", "GET", `${at}/branch_protections/main`);
  await keep("branch.missing", "GET", `${at}/branches/nope`);
  await keep("pull.missing", "GET", `${at}/pulls/99`);
  await keep("issue.close.blocked", "PATCH", `${at}/issues/${blocked}`, { state: "closed" });
  await call("POST", `${at}/issues/1/dependencies`, { owner: USER, repo, index: out["issue.blocker"].body.number });
  await keep("pull.close.blocked", "PATCH", `${at}/pulls/1`, { state: "closed" });
  await keep("assets", "GET", `${at}/issues/1/assets`);
  await keep("asset.delete", "DELETE", `${at}/issues/1/assets/${out["asset.create"].body.id}`);
  rmSync(work.dir, { recursive: true, force: true });
  return out;
}

async function record15(server) {
  const call = client(server);
  return { version: await call("GET", "/version") };
}

try {
  const servers = start();
  const fixtures = { forgejo17: await record17(servers.forgejo17), forgejo15: await record15(servers.forgejo15) };
  const text = JSON.stringify(fixtures, null, 1).replaceAll(servers.forgejo17.token, "<token>").replaceAll(servers.forgejo15.token, "<token>");
  writeFileSync(fileURLToPath(new URL("./fixtures.json", import.meta.url)), `${text}\n`);
  console.log(`recorded ${Object.keys(fixtures.forgejo17).length} forgejo17 responses and ${Object.keys(fixtures.forgejo15).length} forgejo15 response`);
} finally {
  stop();
}
