import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const [mode, reuse, ...extra] = process.argv.slice(2);
if (mode !== "--live-disposable" || extra.length || (reuse !== undefined && !/^--reuse=[\w.-]+\/[\w.-]+$/.test(reuse))) {
  console.error("usage: node live.mjs --live-disposable [--reuse=<owner/name>]   (--reuse runs on a fixture left by an earlier run instead of creating one)");
  process.exit(2);
}

const CLI = fileURLToPath(new URL("./forge.mjs", import.meta.url));
const gh = (...args) => execFileSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const api = (...args) => JSON.parse(gh("api", ...args));
const login = api("user").login;
const repository = reuse ? reuse.slice("--reuse=".length) : `${login}/forge-live-fixture-${randomUUID()}`;
const run = randomUUID().slice(0, 8);
const branch = `fixture-${run}`;
const file = `fixture-${run}.txt`;
const path = `repos/${repository}`;
const outside = mkdtempSync(join(tmpdir(), "forge-live-"));
let created = false;

function forge(...args) {
  const result = spawnSync(process.execPath, [CLI, ...args, "--repo", repository], { cwd: outside, encoding: "utf8" });
  return { out: result.stdout, status: result.status };
}
function forgeJson(...args) {
  const { out, status } = forge(...args, "--json");
  assert.equal(status, 0, `forge ${args.join(" ")} failed:\n${out}`);
  return JSON.parse(out);
}
async function waitFor(label, read, matches) {
  for (let attempt = 0; attempt < 30; attempt++) {
    const value = read();
    if (matches(value)) return value;
    await delay(1000);
  }
  throw new Error(`fixture did not reach ${label}`);
}
const pass = (line) => console.log(`PASS: ${line}`);
const put = (branch, file, text, message, sha) =>
  api(`${path}/contents/${file}`, "-X", "PUT", "-f", `branch=${branch}`, "-f", `message=${message}`, "-f", `content=${Buffer.from(text).toString("base64")}`, ...(sha ? ["-f", `sha=${sha}`] : []));

try {
  const repo = reuse ? api(path) : api("user/repos", "-X", "POST", "-f", `name=${repository.split("/")[1]}`, "-F", "private=true", "-F", "auto_init=true");
  created = !reuse;
  assert.equal(repo.private, true);
  assert.match(repository, /\/forge-live-fixture-/);
  console.log(`${reuse ? "Reusing" : "Created"} private disposable fixture ${repository}`);
  const base = repo.default_branch;

  assert.equal(forgeJson("repo", "default-branch"), base);
  assert.equal(forgeJson("repo", "whoami"), login);
  assert.deepEqual(forgeJson("repo", "view"), { repo: `github.com/${repository}`, origin: null, defaultBranch: base });
  assert.equal(forgeJson().forge.repo, `github.com/${repository}`);
  pass("repo default-branch, repo whoami, repo view, and the home view's target");

  const rules = forgeJson("repo", "rules");
  assert.equal(rules.branch, base);
  assert.deepEqual(rules.requiredChecks, []);
  assert.ok(["no", "unknown"].includes(rules.enforced), rules.enforced);
  assert.equal(rules.enforced === "unknown", rules.unread.length > 0);
  const rulesText = forge("repo", "rules");
  assert.equal(rulesText.status, 0);
  assert.match(rulesText.out, /merge directly with forge pr merge <number> --squash --head <verified-head>/);
  console.log(rulesText.out.trimEnd());
  pass(`repo rules on a fixture with no rules says enforced: ${rules.enforced}, and help says to merge directly`);

  const baseSha = api(`${path}/git/ref/heads/${base}`).object.sha;
  api(`${path}/git/refs`, "-X", "POST", "-f", `ref=refs/heads/${branch}`, "-f", `sha=${baseSha}`);
  const first = put(branch, file, "first\nsecond\nthird\n", "Add fixture");

  const pr = forgeJson("pr", "create", "--title", "Disposable forge test", "--body", "Opened by forge live.mjs", "--base", base, "--head", branch);
  assert.equal(pr.created, true);
  assert.equal(forgeJson("pr", "create", "--title", "Again", "--body", "x", "--base", base, "--head", branch).number, pr.number);
  pass(`pr create opened #${pr.number}, and a second create returned the same PR`);

  const view = forge("pr", "view", String(pr.number));
  assert.equal(view.status, 0);
  assert.ok(view.out.trim().split("\n").length < 15, view.out);
  assert.match(view.out, new RegExp(`head: ${branch} ${first.commit.sha}`));
  assert.match(view.out, new RegExp(`author: ${login} \\(owner\\)`));
  console.log(view.out.trimEnd());
  pass("pr view prints state, head, base, and checks in under 15 lines");

  forgeJson("pr", "comment", String(pr.number), "--body", "live comment");
  assert.equal(forgeJson("pr", "comments", String(pr.number), "--author", "@me").comments.length, 1);
  pass("pr comment, then pr comments --author @me finds it");

  assert.match(forge("pr", "checks", String(pr.number)).out, /checks: none reported/);
  pass("pr checks says none reported on a repository with no CI");

  api(`${path}/pulls/${pr.number}/reviews`, "-X", "POST", "-f", "event=COMMENT", "-f", "body=review", "-f", `commit_id=${first.commit.sha}`, "-f", `comments[][path]=${file}`, "-F", "comments[][line]=2", "-f", "comments[][body]=please change");
  const { threads } = forgeJson("pr", "threads", String(pr.number), "--unresolved");
  assert.equal(threads.length, 1);
  const reply = forgeJson("pr", "reply", String(pr.number), threads[0].id, "--body", "changed", "--resolve");
  assert.equal(reply.resolved, true);
  assert.equal(forgeJson("pr", "threads", String(pr.number), "--unresolved").threads.length, 0);
  pass("pr threads lists the review thread, pr reply --resolve answers and resolves it");

  const full = forge("pr", "threads", String(pr.number), "--full");
  assert.match(full.out, new RegExp(`replies\\[1\\]\\{thread,author,created,body\\}:\\n  ${threads[0].id},${login},[^\\n]*,changed`));
  console.log(full.out.trimEnd());
  const reviews = forgeJson("pr", "reviews", String(pr.number)).reviews;
  assert.deepEqual(reviews.map((r) => [r.author, r.state, r.commit, r.body]), [[login, "commented", first.commit.sha, "review"]]);
  console.log(forge("pr", "reviews", String(pr.number)).out.trimEnd());
  pass("pr threads --full prints the reply, and pr reviews prints the review's state, commit, and summary body");

  const label = `fixture-${run}`;
  api(`${path}/labels`, "-X", "POST", "-f", `name=${label}`);
  forgeJson("pr", "edit", String(pr.number), "--add-label", label);
  assert.deepEqual(forgeJson("pr", "view", String(pr.number)).labels, [label]);
  forgeJson("pr", "edit", String(pr.number), "--remove-label", label);
  assert.deepEqual(forgeJson("pr", "view", String(pr.number)).labels, []);
  gh("api", `${path}/labels/${label}`, "-X", "DELETE");
  pass("pr edit --add-label, then --remove-label, leaves no label");

  const second = put(branch, file, "first\nchanged\nthird\n", "Change after verification", first.content.sha);
  await waitFor("new head", () => forgeJson("pr", "view", String(pr.number)), (p) => p.head.sha === second.commit.sha);
  await waitFor("mergeable", () => api(`${path}/pulls/${pr.number}`), (p) => p.mergeable === true);

  const stale = forge("pr", "merge", String(pr.number), "--squash", "--head", first.commit.sha);
  assert.equal(stale.status, 1, stale.out);
  assert.match(stale.out, /code: HEAD_MOVED/);
  assert.equal(forgeJson("pr", "view", String(pr.number)).state, "open");
  console.log(stale.out.trimEnd());
  pass("pr merge with the stale head is refused, exit 1, and the PR stays open");

  const merged = forgeJson("pr", "merge", String(pr.number), "--squash", "--head", second.commit.sha);
  assert.equal(merged.status, "merged");
  const landed = forgeJson("pr", "view", String(pr.number));
  assert.equal(landed.state, "merged");
  assert.equal(landed.mergeCommit, api(`${path}/git/ref/heads/${base}`).object.sha);
  assert.equal(forgeJson("pr", "merge", String(pr.number), "--squash", "--head", second.commit.sha).already, true);
  console.log(forge("pr", "view", String(pr.number)).out.trimEnd());
  pass("pr merge with the current head merges, pr view prints the merge commit at the base tip, and a second merge reports already merged");

  const dropped = `dropped-${run}`;
  api(`${path}/git/refs`, "-X", "POST", "-f", `ref=refs/heads/${dropped}`, "-f", `sha=${api(`${path}/git/ref/heads/${base}`).object.sha}`);
  put(dropped, `dropped-${run}.txt`, "drop\n", "Add a change to drop");
  const doomed = forgeJson("pr", "create", "--title", "Disposable PR to close", "--body", "closing", "--base", base, "--head", dropped);
  const closedPr = forge("pr", "close", String(doomed.number), "--comment", "not needed");
  assert.equal(closedPr.status, 0, closedPr.out);
  console.log(closedPr.out.trimEnd());
  assert.equal(forgeJson("pr", "view", String(doomed.number)).state, "closed");
  assert.equal(forgeJson("pr", "comments", String(doomed.number)).comments.at(-1).body, "not needed");
  const again = forgeJson("pr", "close", String(doomed.number));
  assert.equal(again.already, true);
  gh("api", `${path}/git/refs/heads/${dropped}`, "-X", "DELETE");
  const onMerged = forge("pr", "close", String(pr.number));
  assert.equal(onMerged.status, 1, onMerged.out);
  assert.match(onMerged.out, /code: ALREADY_MERGED/);
  console.log(onMerged.out.trimEnd());
  pass("pr close --comment closes with the comment, a second close succeeds, and closing a merged PR is refused");

  const parent = forgeJson("issue", "create", "--title", "Parent", "--body", "map");
  const child = forgeJson("issue", "create", "--title", "Child", "--body", "slice", "--label", "bug");
  assert.deepEqual(forgeJson("issue", "depend", String(child.number), "--blocked-by", String(parent.number)).blockers.map((i) => i.number), [parent.number]);
  assert.equal(forgeJson("issue", "depend", String(child.number), "--blocked-by", String(parent.number)).blockers.length, 1);
  assert.deepEqual(forgeJson("issue", "sub", String(parent.number), "--add", String(child.number)).subIssues.map((i) => i.number), [child.number]);
  forgeJson("issue", "comment", String(child.number), "--body", "note");
  forgeJson("issue", "edit", String(child.number), "--add-assignee", "@me");
  assert.deepEqual(forgeJson("issue", "view", String(child.number)).assignees, [login]);
  assert.deepEqual(forgeJson("issue", "sub", String(parent.number)).subIssues.map((i) => i.assignees), [[login]]);
  console.log(forge("issue", "sub", String(parent.number)).out.trimEnd());
  forgeJson("issue", "edit", String(child.number), "--remove-assignee", "@me");
  assert.deepEqual(forgeJson("issue", "view", String(child.number)).assignees, []);
  forgeJson("issue", "edit", String(child.number), "--add-assignee", "@me");
  console.log(forge("issue", "view", String(child.number)).out.trimEnd());
  forgeJson("issue", "close", String(child.number), "--comment", "done");
  const closed = forgeJson("issue", "view", String(child.number));
  assert.equal(closed.state, "closed");
  assert.deepEqual(closed.labels, ["bug"]);
  assert.equal(closed.comments.length, 2);
  const listed = forgeJson("issue", "list", "--state", "all", "--limit", "1000").issues.map((i) => i.number);
  assert.ok(listed.includes(parent.number) && listed.includes(child.number), listed.join(" "));
  pass("issue create, depend (once), sub, comment, edit (assignees added, shown in view and sub, removed), close, view, and list");

  const capped = forge("issue", "list", "--state", "all", "--limit", "1");
  assert.match(capped.out, /count: "1 \(limit reached, more exist\)"/);
  pass("issue list --limit 1 says the limit was reached");

  const missing = forge("pr", "view", "999999", "--json");
  assert.equal(missing.status, 1);
  const error = JSON.parse(missing.out);
  assert.equal(error.code, "NOT_FOUND");
  assert.ok(error.help.length > 0);
  pass("a missing PR is NOT_FOUND with a help line, as JSON under --json");
} finally {
  rmSync(outside, { recursive: true, force: true });
  if (created) {
    try {
      gh("repo", "delete", repository, "--yes");
      console.log(`Deleted private disposable fixture ${repository}`);
    } catch (error) {
      console.error(`Could not delete private fixture ${repository}: ${String(error.stderr ?? error.message).trim()}`);
      console.error(`Delete it by hand:\n  gh repo delete ${repository} --yes`);
      process.exitCode = 1;
    }
  }
}
