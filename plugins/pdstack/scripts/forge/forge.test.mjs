import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("./forge.mjs", import.meta.url));
const skip = process.platform === "win32" ? "needs a shebang script as gh" : false;
const root = mkdtempSync(join(tmpdir(), "forge-cli-"));
after(() => rmSync(root, { recursive: true, force: true }));

const FAKE_GH = `#!${process.execPath}
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2);
const stdin = args.includes("-") ? readFileSync(0, "utf8") : "";
appendFileSync(process.env.FAKE_GH_CALLS, JSON.stringify({ args, stdin, repo: process.env.GH_REPO ?? null, host: process.env.GH_HOST ?? null, prompt: process.env.GH_PROMPT_DISABLED ?? null }) + "\\n");
const rules = JSON.parse(readFileSync(process.env.FAKE_GH_RULES, "utf8"));
const line = args.join(" ");
const index = rules.findIndex((r) => new RegExp(r.when).test(line));
if (index < 0) { process.stderr.write("fake gh: no rule for " + line); process.exit(99); }
const counts = existsSync(process.env.FAKE_GH_COUNTS) ? JSON.parse(readFileSync(process.env.FAKE_GH_COUNTS, "utf8")) : {};
const seen = counts[index] ?? 0;
writeFileSync(process.env.FAKE_GH_COUNTS, JSON.stringify({ ...counts, [index]: seen + 1 }));
const rule = rules[index];
const replies = rule.replies ?? [rule];
const reply = replies[Math.min(seen, replies.length - 1)];
if (reply.stdout !== undefined) process.stdout.write(typeof reply.stdout === "string" ? reply.stdout : JSON.stringify(reply.stdout));
if (reply.stderr) process.stderr.write(reply.stderr);
process.exit(reply.status ?? 0);
`;

const GIT = skip ? "" : execFileSync("which", ["git"], { encoding: "utf8" }).trim();
let runs = 0;
function forge(argv, rules = [], { stdin, remote = "https://github.com/acme/widgets.git", upstream, config, withGh = true, sshHosts, env = {} } = {}) {
  const dir = join(root, String(runs++));
  const bin = join(dir, "bin");
  const repo = join(dir, "repo");
  mkdirSync(bin, { recursive: true });
  symlinkSync(GIT, join(bin, "git"));
  mkdirSync(join(repo, ".agents"), { recursive: true });
  execFileSync("git", ["init", "-q", repo]);
  if (remote) execFileSync("git", ["-C", repo, "remote", "add", "origin", remote]);
  if (upstream) execFileSync("git", ["-C", repo, "remote", "add", "upstream", upstream]);
  if (config) writeFileSync(join(repo, ".agents", "pdstack.json"), JSON.stringify(config));
  if (sshHosts) {
    writeFileSync(join(bin, "ssh"), `#!${process.execPath}\nconst hosts = ${JSON.stringify(sshHosts)};\nconst host = process.argv.at(-1);\nconsole.log("hostname " + (hosts[host] ?? host));\n`);
    chmodSync(join(bin, "ssh"), 0o755);
  }
  if (withGh) {
    writeFileSync(join(bin, "gh"), FAKE_GH);
    chmodSync(join(bin, "gh"), 0o755);
  }
  const files = { FAKE_GH_RULES: join(dir, "rules.json"), FAKE_GH_CALLS: join(dir, "calls.jsonl"), FAKE_GH_COUNTS: join(dir, "counts.json") };
  writeFileSync(files.FAKE_GH_RULES, JSON.stringify(rules));
  writeFileSync(files.FAKE_GH_CALLS, "");
  const result = spawnSync(process.execPath, [CLI, ...argv], {
    cwd: repo,
    input: stdin,
    encoding: "utf8",
    env: { ...process.env, ...files, HOME: dir, PATH: bin, GH_REPO: "", GH_HOST: "", ...env },
  });
  const calls = readFileSync(files.FAKE_GH_CALLS, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  return { out: result.stdout, status: result.status, calls, argv: calls.map((c) => c.args.join(" ")) };
}

const rollup = [
  { __typename: "CheckRun", name: "test", workflowName: "CI", conclusion: "FAILURE", status: "COMPLETED", startedAt: "2026-12-01T10:00:00Z", detailsUrl: "https://x/1" },
  { __typename: "CheckRun", name: "test", workflowName: "CI", conclusion: "SUCCESS", status: "COMPLETED", startedAt: "2026-12-01T11:00:00Z", detailsUrl: "https://x/2" },
  { __typename: "CheckRun", name: "lint", workflowName: "CI", conclusion: "", status: "IN_PROGRESS", startedAt: "2026-12-01T11:00:00Z", detailsUrl: "https://x/3" },
  { __typename: "StatusContext", context: "deploy", state: "SUCCESS", targetUrl: "https://x/4" },
];
const PR = {
  number: 101,
  title: "feat: add widgets",
  state: "OPEN",
  isDraft: false,
  url: "https://github.com/acme/widgets/pull/101",
  author: { login: "octo" },
  headRefName: "feat/widgets",
  headRefOid: "1111111111111111111111111111111111111111",
  headRepository: { name: "widgets" },
  headRepositoryOwner: { login: "acme" },
  baseRefName: "main",
  isCrossRepository: false,
  mergeable: "MERGEABLE",
  mergeStateStatus: "BLOCKED",
  reviewDecision: "REVIEW_REQUIRED",
  statusCheckRollup: rollup,
  labels: [{ name: "enhancement" }],
  body: "Adds widgets.\n\nLong body.",
  mergedAt: null,
};
const HEAD = PR.headRefOid;
const ROLE = { when: "^api repos/\\{owner\\}/\\{repo\\}/pulls/101 --jq \\.author_association$", stdout: "CONTRIBUTOR\n" };
const STALE = "2222222222222222222222222222222222222222";
const prState = (state, extra = {}) => ({ stdout: { data: { repository: { pullRequest: { state, headRefOid: HEAD, isInMergeQueue: false, autoMergeRequest: null, ...extra } } } } });

describe("forge CLI on GitHub", { skip }, () => {
  test("pr view replaces gh pr view --json in post-merge-cleanup.mjs, signals.mjs, and opening-a-pr step 1", () => {
    const { out, status, calls } = forge(["pr", "view", "101"], [{ when: "^pr view 101 --json", stdout: PR }, ROLE]);
    assert.equal(status, 0);
    assert.ok(out.trim().split("\n").length < 15, out);
    assert.match(out, /state: open/);
    assert.match(out, new RegExp(`head: feat/widgets ${HEAD}`));
    assert.match(out, /base: main/);
    assert.match(out, /checks: "2 passed, 0 failed, 1 pending, 3 total"/);
    assert.match(out, /mergeable: yes \(blocked\)/);
    assert.match(out, /forge pr merge 101 --squash --head <verified-head>/);
    assert.equal(calls[0].repo, "");
    assert.equal(calls[0].prompt, "1");
  });

  test("pr view counts only the latest run of a re-run check", () => {
    const { out } = forge(["pr", "view", "101"], [{ when: "^pr view", stdout: PR }, ROLE]);
    assert.match(out, /checks: "2 passed, 0 failed, 1 pending, 3 total"/);
  });

  test("pr view --json prints the forge-neutral shape scripts read", () => {
    const { out } = forge(["pr", "view", "101", "--json"], [{ when: "^pr view", stdout: PR }, ROLE]);
    const pr = JSON.parse(out);
    assert.deepEqual(pr.head, { ref: "feat/widgets", sha: HEAD, repo: "acme/widgets" });
    assert.deepEqual(pr.base, { ref: "main" });
    assert.equal(pr.state, "open");
    assert.equal(pr.crossRepository, false);
    assert.deepEqual(pr.labels, ["enhancement"]);
    assert.equal(pr.body, PR.body);
  });

  test("pr view --full adds the body and every check", () => {
    const { out } = forge(["pr", "view", "101", "--full"], [{ when: "^pr view", stdout: PR }, ROLE]);
    assert.match(out, /Long body/);
    assert.match(out, /checks\[3\]\{name,workflow,bucket,link\}:/);
  });

  test("pr view shows the author's role on the repository, read from the REST author_association", () => {
    const { out, argv } = forge(["pr", "view", "101"], [{ when: "^pr view", stdout: PR }, ROLE]);
    assert.ok(argv.includes("api repos/{owner}/{repo}/pulls/101 --jq .author_association"), argv.join("\n"));
    assert.match(out, /author: octo \(contributor\)/);
    assert.equal(JSON.parse(forge(["pr", "view", "101", "--json"], [{ when: "^pr view", stdout: PR }, ROLE]).out).authorRole, "contributor");
  });

  test("pr view prints the merge commit of a merged PR, and none for an open one", () => {
    const merged = { ...PR, state: "MERGED", mergedAt: "2026-12-16T00:00:00Z", mergeCommit: { oid: "3333333333333333333333333333333333333333" } };
    const { out, argv } = forge(["pr", "view", "101"], [{ when: "^pr view", stdout: merged }, ROLE]);
    assert.match(argv[0], /--json \S*,mergedAt,mergeCommit$/);
    assert.match(out, /state: merged[\s\S]*mergeCommit: "3333333333333333333333333333333333333333"/);
    assert.equal(JSON.parse(forge(["pr", "view", "101", "--json"], [{ when: "^pr view", stdout: merged }, ROLE]).out).mergeCommit, "3333333333333333333333333333333333333333");
    assert.doesNotMatch(forge(["pr", "view", "101"], [{ when: "^pr view", stdout: PR }, ROLE]).out, /mergeCommit/);
  });

  test("pr close replaces gh pr close in issue-tracker.md triage, with an optional comment", () => {
    const { out, status, argv } = forge(["pr", "close", "7", "--comment", "Out of scope"], [{ when: "^pr close 7 --comment Out of scope$", stdout: "" }]);
    assert.equal(status, 0, out);
    assert.deepEqual(argv, ["pr close 7 --comment Out of scope"]);
    assert.match(out, /pr:\n {2}number: 7\n {2}state: closed\n {2}already: false/);
    const again = forge(["pr", "close", "7", "--comment", "late"], [{ when: "^pr close", stderr: "! Pull request acme/widgets#7 (x) is already closed\n" }]);
    assert.equal(again.status, 0, again.out);
    assert.match(again.out, /already: true\nhelp\[1\]:\n {2}The PR was already closed, so the comment was not posted: forge pr comment 7 --body-file <file>/);
    assert.deepEqual(forge(["pr", "close", "7"], [{ when: "^pr close 7$", stdout: "" }]).argv, ["pr close 7"]);
    const merged = forge(["pr", "close", "7"], [{ when: "^pr close", status: 1, stderr: "X Pull request acme/widgets#7 (x) can't be closed because it was already merged\n" }]);
    assert.equal(merged.status, 1);
    assert.match(merged.out, /error: "the PR is already merged, so it cannot be closed"\ncode: ALREADY_MERGED\nhelp\[1\]:\n {2}forge pr view 7/);
  });

  test("pr edit adds and removes labels, replacing gh pr edit --add-label/--remove-label in issue-tracker.md", () => {
    const { status, argv } = forge(["pr", "edit", "7", "--add-label", "triaged", "--remove-label", "needs-info", "--remove-label", "bug"], [{ when: "^pr edit", stdout: "https://github.com/acme/widgets/pull/7\n" }]);
    assert.equal(status, 0);
    assert.deepEqual(argv, ["pr edit 7 --add-label triaged --remove-label needs-info --remove-label bug"]);
  });

  test("pr list replaces gh pr list --author @me --state all in worktree-audit.mjs", () => {
    const { out, argv } = forge(["pr", "list", "--author", "@me", "--state", "all", "--limit", "1000"], [
      { when: "^pr list", stdout: [{ number: 5, title: "x", state: "MERGED", isDraft: false, author: { login: "octo" }, headRefName: "feat/x", headRefOid: HEAD }] },
    ]);
    assert.equal(argv[0], "pr list --state all --limit 1001 --json number,title,state,isDraft,author,headRefName,headRefOid --author @me");
    assert.match(out, /count: 1\nprs\[1\]\{number,state,head,title\}:\n {2}5,merged,feat\/x,x/);
  });

  test("pr list --base asks gh for the PRs into that branch", () => {
    const { out, argv } = forge(["pr", "list", "--base", "develop", "--state", "all", "--limit", "1"], [
      { when: "^pr list", stdout: [{ number: 9, title: "x", state: "MERGED", isDraft: false, author: { login: "octo" }, headRefName: "feat/x", headRefOid: HEAD }] },
    ]);
    assert.equal(argv[0], "pr list --state all --limit 2 --json number,title,state,isDraft,author,headRefName,headRefOid --base develop");
    assert.match(out, /count: 1\nprs\[1\]\{number,state,head,title\}:\n {2}9,merged,feat\/x,x/);
  });

  test("pr list says so when nothing matches", () => {
    const { out, status } = forge(["pr", "list"], [{ when: "^pr list", stdout: [] }]);
    assert.equal(status, 0);
    assert.match(out, /^count: 0\nprs\[0\]:/);
  });

  test("pr create replaces gh pr create in opening-a-pr step 8, with the body on stdin", () => {
    const { out, calls } = forge(["pr", "create", "--title", "feat: x", "--body-file", "-", "--base", "feat/base"], [
      { when: "^pr create", stdout: "https://github.com/acme/widgets/pull/7\n" },
    ], { stdin: "## Why\nBecause." });
    assert.deepEqual(calls[0].args, ["pr", "create", "--title", "feat: x", "--body-file", "-", "--base", "feat/base"]);
    assert.equal(calls[0].stdin, "## Why\nBecause.");
    assert.match(out, /number: 7\n {2}url: "https:\/\/github.com\/acme\/widgets\/pull\/7"\n {2}created: true/);
  });

  test("pr create returns the open PR for the same head instead of failing", () => {
    const { out, status } = forge(["pr", "create", "--title", "t", "--body", "b"], [
      { when: "^pr create", status: 1, stderr: 'a pull request for branch "feat/x" into branch "main" already exists:\nhttps://github.com/acme/widgets/pull/9\n' },
    ]);
    assert.equal(status, 0);
    assert.match(out, /number: 9[\s\S]*created: false/);
  });

  test("pr edit replaces gh pr edit <pr> --base <trunk> in merge-safety.md", () => {
    const { argv } = forge(["pr", "edit", "7", "--base", "main"], [{ when: "^pr edit", stdout: "https://github.com/acme/widgets/pull/7\n" }]);
    assert.equal(argv[0], "pr edit 7 --base main");
  });

  test("pr comment replaces gh pr comment for the review-gate comment in opening-a-pr step 9", () => {
    const { out, calls } = forge(["pr", "comment", "7", "--body", "review-gate: passed abc"], [
      { when: "^pr comment 7 --body-file -", stdout: "https://github.com/acme/widgets/pull/7#issuecomment-1\n" },
    ]);
    assert.equal(calls[0].stdin, "review-gate: passed abc");
    assert.match(out, /issuecomment-1/);
  });

  test("an empty body file is refused before gh runs (the gh body write guard)", () => {
    const { out, status, calls } = forge(["pr", "edit", "7", "--body-file", "-"], [], { stdin: "" });
    assert.equal(status, 2);
    assert.match(out, /refusing to write an empty body/);
    assert.equal(calls.length, 0);
  });

  test("pr comments --author @me replaces gh api user plus the gate-comment lookup in opening-a-pr", () => {
    const { out, argv } = forge(["pr", "comments", "7", "--author", "@me"], [
      { when: "^api user$", stdout: { login: "me" } },
      { when: "issues/7/comments", stdout: [[
        { id: 1, user: { login: "bot" }, created_at: "2026-12-01T00:00:00Z", body: "noise" },
        { id: 2, user: { login: "me" }, created_at: "2026-12-02T00:00:00Z", body: "review-gate: passed abc\npasses: deslop" },
      ]] },
    ]);
    assert.ok(argv.includes("api --paginate --slurp repos/{owner}/{repo}/issues/7/comments?per_page=100"));
    assert.match(out, /count: 1\ncomments\[1\]\{id,author,created,body\}:\n {2}2,me,/);
    assert.doesNotMatch(out, /noise/);
  });

  test("pr threads and pr reply --resolve replace the review-thread GraphQL in babysit and get-pr-comments", () => {
    const thread = (id, isResolved) => ({ id, isResolved, path: "a.js", line: 3, originalLine: 3, comments: { totalCount: 2, nodes: [{ author: { login: "rev" }, body: "fix this" }] } });
    const page = { data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [thread("T1", false), thread("T2", true)] } } } } };
    const listed = forge(["pr", "threads", "7", "--unresolved"], [{ when: "^api graphql --paginate", stdout: [page] }]);
    assert.match(listed.out, /count: 1\nunresolved: 1\nthreads\[1\]\{id,resolved,path,line,author,comments,body\}:\n {2}T1,false,a.js,3,rev,2,fix this/);
    assert.ok(listed.calls[0].args.includes("owner={owner}") && listed.calls[0].args.includes("name={repo}") && listed.calls[0].args.includes("number=7"));

    const replied = forge(["pr", "reply", "7", "T1", "--body", "fixed in abc", "--resolve"], [
      { when: "addPullRequestReviewThreadReply", stdout: { data: { addPullRequestReviewThreadReply: { comment: { url: "https://u" } } } } },
      { when: "resolveReviewThread", stdout: { data: { resolveReviewThread: { thread: { isResolved: true } } } } },
    ]);
    assert.ok(replied.calls[0].args.includes("thread=T1") && replied.calls[0].args.includes("body=fixed in abc"));
    assert.match(replied.out, /resolved: true/);
  });

  test("pr threads counts replies by default and prints every reply whole with --full", () => {
    const comment = (login, body, createdAt) => ({ author: { login }, body, createdAt });
    const nodes = [
      { id: "T1", isResolved: false, path: "a.js", line: 3, originalLine: 3, comments: { totalCount: 3, nodes: [comment("rev", "fix this", "t1"), comment("me", "why?", "t2"), comment("rev", "because\nof the race", "t3")] } },
      { id: "T2", isResolved: false, path: "b.js", line: 9, originalLine: 9, comments: { totalCount: 1, nodes: [comment("rev", "typo", "t4")] } },
    ];
    const rules = [{ when: "^api graphql --paginate", stdout: [{ data: { repository: { pullRequest: { reviewThreads: { nodes } } } } }] }];
    const compact = forge(["pr", "threads", "7"], rules);
    assert.match(compact.calls[0].args.find((a) => a.startsWith("query=")), /comments\(first: 100\) \{ totalCount nodes \{ author \{ login \} body createdAt \} \}/);
    assert.match(compact.out, /T1,false,a.js,3,rev,3,fix this\n {2}T2,false,b.js,9,rev,1,typo/);
    assert.doesNotMatch(compact.out, /replies/);
    assert.match(compact.out, /forge pr threads 7 --full/);
    assert.match(forge(["pr", "threads", "7", "--unresolved"], rules).out, /forge pr threads 7 --unresolved --full/);
    const full = forge(["pr", "threads", "7", "--full"], rules);
    assert.match(full.out, /replies\[2\]\{thread,author,created,body\}:\n {2}T1,me,t2,why\?\n {2}T1,rev,t3,"because\\nof the race"/);
    assert.doesNotMatch(full.out, /--full/);
    const json = JSON.parse(forge(["pr", "threads", "7", "--json"], rules).out);
    assert.deepEqual(json.threads[0].replies, [{ author: "me", created: "t2", body: "why?" }, { author: "rev", created: "t3", body: "because\nof the race" }]);
    assert.equal(json.threads[0].body, "fix this");
  });

  test("pr reviews prints each review's state, reviewed commit, and summary body, and drops the empty reviews thread replies leave", () => {
    const rules = [{ when: "^api --paginate --slurp repos/\\{owner\\}/\\{repo\\}/pulls/7/reviews\\?per_page=100$", stdout: [[
      { id: 81, user: { login: "rev" }, state: "CHANGES_REQUESTED", commit_id: HEAD, submitted_at: "2026-12-01T00:00:00Z", body: "Two problems:\n1. race\n2. leak" },
      { id: 82, user: { login: "bot" }, state: "APPROVED", commit_id: STALE, submitted_at: "2026-12-02T00:00:00Z", body: "" },
      { id: 83, user: { login: "rev" }, state: "COMMENTED", commit_id: HEAD, submitted_at: "2026-12-03T00:00:00Z", body: "" },
    ]] }];
    const { out, status } = forge(["pr", "reviews", "7"], rules);
    assert.equal(status, 0, out);
    assert.match(out, /count: 2\nreviews\[2\]\{id,author,state,commit,submitted,body\}:\n {2}81,rev,changes_requested,"1111111","2026-12-01T00:00:00Z","Two problems: 1\. race 2\. leak"\n {2}82,bot,approved,"2222222",/);
    assert.ok(forge(["pr", "reviews", "7", "--full"], rules).out.includes(`81,rev,changes_requested,"${HEAD}","2026-12-01T00:00:00Z","Two problems:\\n1. race\\n2. leak"`));
    assert.equal(JSON.parse(forge(["pr", "reviews", "7", "--json"], rules).out).reviews[0].body, "Two problems:\n1. race\n2. leak");
  });

  test("pr checks replaces gh pr checks --json in fix-ci, failing first, exit 0 though gh exits 1", () => {
    const checks = [
      { name: "build", state: "SUCCESS", bucket: "pass", workflow: "CI", link: "https://github.com/acme/widgets/actions/runs/1/job/11" },
      { name: "test", state: "FAILURE", bucket: "fail", workflow: "CI", link: "https://github.com/acme/widgets/actions/runs/1/job/12" },
    ];
    const { out, status } = forge(["pr", "checks", "7"], [{ when: "^pr checks", status: 1, stdout: checks }]);
    assert.equal(status, 0);
    assert.match(out, /checks: "1 passed, 1 failed, 2 total"\nnot_passing\[1\]\{name,workflow,bucket,link\}:\n {2}test,CI,fail,/);
    assert.match(out, /forge pr checks 7 --logs/);

    const logged = forge(["pr", "checks", "7", "--logs"], [
      { when: "^pr checks", status: 1, stdout: checks },
      { when: "^api repos/\\{owner\\}/\\{repo\\}/actions/jobs/12/logs$", stdout: "2026-12-16T16:49:35.1Z line one\n2026-12-16T16:49:35.2Z AssertionError: boom\n2026-12-16T16:49:35.3Z ##[error]Process completed with exit code 1.\n2026-12-16T16:49:36.0Z Post job cleanup.\n" },
    ]);
    assert.match(logged.out, /log: test\nline one\nAssertionError: boom\n##\[error\]Process completed with exit code 1\.$/m);
    assert.doesNotMatch(logged.out, /Post job cleanup/);
  });

  test("pr checks says so when the head has no checks", () => {
    const { out, status } = forge(["pr", "checks", "7"], [{ when: "^pr checks", status: 1, stderr: "no checks reported on the 'feat/x' branch" }]);
    assert.equal(status, 0);
    assert.match(out, /checks: none reported/);
  });

  test("pr merge --head maps to --match-head-commit, as merge-safety.md requires", () => {
    const { out, status, argv } = forge(["pr", "merge", "7", "--squash", "--head", HEAD], [
      { when: "^api graphql", replies: [prState("OPEN"), prState("MERGED")] },
      { when: "^pr merge", stdout: "" },
    ]);
    assert.equal(status, 0);
    assert.ok(argv.includes(`pr merge 7 --squash --match-head-commit ${HEAD}`), argv.join("\n"));
    assert.match(out, /status: merged/);
  });

  test("pr merge with a stale head is refused with HEAD_MOVED and exit 1", () => {
    const { out, status } = forge(["pr", "merge", "7", "--squash", "--head", STALE], [
      { when: "^api graphql", stdout: prState("OPEN").stdout },
      { when: "^pr merge", status: 1, stderr: "X Pull request acme/widgets#7 is not mergeable: Head branch was modified. Review and try the merge again." },
    ]);
    assert.equal(status, 1);
    assert.match(out, /code: HEAD_MOVED/);
    assert.match(out, /forge pr view 7/);
  });

  test("pr merge on a PR already merged at that head succeeds without merging again", () => {
    const { out, status, argv } = forge(["pr", "merge", "7", "--squash", "--head", HEAD], [{ when: "^api graphql", stdout: prState("MERGED").stdout }]);
    assert.equal(status, 0);
    assert.match(out, /already: true/);
    assert.ok(!argv.some((a) => a.startsWith("pr merge")));
  });

  test("pr merge on a PR already queued at that head does not queue it again, and a different head is refused", () => {
    const queued = prState("OPEN", { isInMergeQueue: true }).stdout;
    const again = forge(["pr", "merge", "7", "--squash", "--head", HEAD], [{ when: "^api graphql", stdout: queued }]);
    assert.match(again.out, /status: queued[\s\S]*already: true/);
    assert.ok(!again.argv.some((a) => a.startsWith("pr merge")));
    const other = forge(["pr", "merge", "7", "--squash", "--head", STALE], [{ when: "^api graphql", stdout: queued }]);
    assert.equal(other.status, 1);
    assert.match(other.out, /code: HEAD_MOVED/);
  });

  test("pr auto on a PR with auto-merge already on at that head reports the pending method", () => {
    const pending = prState("OPEN", { autoMergeRequest: { mergeMethod: "REBASE" } }).stdout;
    const { out, argv } = forge(["pr", "auto", "7", "--squash", "--head", HEAD], [{ when: "^api graphql", stdout: pending }]);
    assert.match(out, /status: auto\n {2}method: rebase[\s\S]*already: true/);
    assert.ok(!argv.some((a) => a.startsWith("pr merge")));
  });

  test("pr merge reports a queued merge as queued, not merged", () => {
    const { out } = forge(["pr", "merge", "7", "--squash", "--head", HEAD], [
      { when: "^api graphql", replies: [prState("OPEN"), prState("OPEN", { isInMergeQueue: true })] },
      { when: "^pr merge", stdout: "" },
    ]);
    assert.match(out, /status: queued/);
  });

  test("pr auto and pr cancel-auto replace gh pr merge --auto and --disable-auto in shipping", () => {
    const auto = forge(["pr", "auto", "7", "--squash", "--head", HEAD], [
      { when: "^api graphql", replies: [prState("OPEN"), prState("OPEN", { autoMergeRequest: { enabledAt: "now" } })] },
      { when: "^pr merge", stdout: "" },
    ]);
    assert.ok(auto.argv.includes(`pr merge 7 --squash --match-head-commit ${HEAD} --auto`));
    assert.match(auto.out, /status: auto/);
    const cancel = forge(["pr", "cancel-auto", "7"], [
      { when: "^pr merge 7 --disable-auto", stdout: "" },
      { when: "^api graphql", stdout: prState("OPEN").stdout },
    ]);
    assert.match(cancel.out, /status: open/);
  });

  test("pr diff replaces gh pr diff, with file counts by default and the patch on --patch", () => {
    const rules = [
      { when: "^pr view 7 --json files", stdout: { files: [{ path: "a.js", additions: 3, deletions: 1 }] } },
      { when: "^pr diff 7", stdout: "diff --git a/a.js b/a.js\n" },
    ];
    assert.match(forge(["pr", "diff", "7"], rules).out, /count: 1\nadditions: 3\ndeletions: 1\nfiles\[1\]/);
    assert.match(forge(["pr", "diff", "7", "--patch"], rules).out, /diff --git a\/a.js b\/a.js/);
  });

  describe("pr evidence", () => {
    const dir = mkdtempSync(join(root, "evidence-"));
    const shot = join(dir, "after.png");
    const page = join(dir, "coverage.html");
    const notes = join(dir, "notes.md");
    writeFileSync(shot, "png");
    writeFileSync(page, "<p>coverage</p>");
    writeFileSync(notes, "Ran node --test: 229 pass.\n");
    const URL_1 = "https://github.com/acme/widgets/pull/101/artifacts/1";
    const view = (extra = {}) => ({ when: "^pr view 101 --json url,headRefOid,body,statusCheckRollup$", stdout: { ...PR, ...extra } });
    const ready = [
      { when: "^--version$", stdout: "gh version 2.107.0 (2026-12-10)\n" },
      { when: "^extension list$", stdout: "gh pr-artifact\tgithub/gh-pr-artifact\tv0.5.1\n" },
    ];
    const published = (status) => ({ when: `^pr-artifact publish 101 --body-file - --name verification-report --commit ${HEAD}`, stdout: `${status}\t1\tverification-report\t-\t\n` });
    const listed = (commitOid = HEAD) => ({ when: `^pr-artifact list 101 --commit ${HEAD} --json number,name,commitOid,url$`, stdout: [{ number: 1, name: "verification-report", commitOid, url: URL_1 }] });
    const edit = { when: "^pr edit 101 --body-file -", stdout: "https://github.com/acme/widgets/pull/101\n" };

    test("publishes the report as an artifact pinned to the head, and the core image inline in the body", () => {
      const { out, status, calls, argv } = forge(["pr", "evidence", "101", notes, shot, `${dir}/./after.png`], [...ready, view(), published("created"), listed(), edit]);
      assert.equal(status, 0, out);
      const publish = calls.find((c) => c.args[0] === "pr-artifact" && c.args[1] === "publish");
      assert.deepEqual(publish.args, ["pr-artifact", "publish", "101", "--body-file", "-", "--name", "verification-report", "--commit", HEAD, "--attach", shot]);
      assert.match(publish.stdin, new RegExp(`Verified at head \`${HEAD}\``));
      assert.match(publish.stdin, /Checks at this head:\n- pass: CI \/ test\n- pending: CI \/ lint\n- pass: deploy/);
      assert.match(publish.stdin, /Ran node --test: 229 pass\./);
      assert.equal(publish.stdin.split(`![after.png](<${shot}>)`).length, 2, "the same file twice is one image");
      const body = calls.find((c) => c.args[0] === "pr" && c.args[1] === "edit");
      assert.deepEqual(body.args.slice(-2), ["--attach", shot]);
      assert.ok(body.stdin.startsWith("Adds widgets.\n\nLong body.\n\n<!-- forge:evidence -->"), body.stdin);
      assert.ok(body.stdin.includes(`[verification-report](${URL_1})`));
      assert.equal(body.stdin.split(`![after.png](<${shot}>)`).length, 2, "one inline image in the body");
      assert.doesNotMatch(body.stdin, /Ran node --test/);
      assert.match(out, /published: artifact/);
      assert.ok(out.includes(`where: "${URL_1}"`), out);
      assert.ok(out.includes(`head: "${HEAD}"`), out);
      assert.doesNotMatch(out, /Published to the PR body/);
      assert.ok(argv.indexOf(argv.find((a) => a.startsWith("pr-artifact list"))) < argv.indexOf(argv.find((a) => a.startsWith("pr edit"))));
    });

    test("a second run updates the same artifact by name and replaces only the marked body section", () => {
      const before = "Adds widgets.\n\n<!-- forge:evidence -->\nold evidence\n<!-- /forge:evidence -->\n\nFooter.";
      const { status, calls } = forge(["pr", "evidence", "101", notes], [...ready, view({ body: before }), published("updated"), listed(), edit]);
      assert.equal(status, 0);
      const body = calls.find((c) => c.args[0] === "pr" && c.args[1] === "edit");
      assert.doesNotMatch(body.stdin, /old evidence/);
      assert.ok(body.stdin.startsWith("Adds widgets.\n\n<!-- forge:evidence -->"));
      assert.ok(body.stdin.endsWith("<!-- /forge:evidence -->\n\nFooter."), body.stdin);
      assert.ok(!body.args.includes("--attach"));
    });

    test("a marker quoted inside a line of the body is text, not the section", () => {
      const quoted = "Adds widgets between `<!-- forge:evidence -->` markers.";
      const { status, calls } = forge(["pr", "evidence", "101", notes], [...ready, view({ body: quoted }), published("created"), listed(), edit]);
      assert.equal(status, 0);
      const body = calls.find((c) => c.args[0] === "pr" && c.args[1] === "edit");
      assert.ok(body.stdin.startsWith(`${quoted}\n\n<!-- forge:evidence -->\n`), body.stdin);
    });

    test("publishes an HTML page as its own artifact at the head", () => {
      const html = { when: `^pr-artifact publish 101 ${page.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} --commit ${HEAD}$`, stdout: "created\t2\tcoverage.html\t-\t\n" };
      const { status, argv } = forge(["pr", "evidence", "101", notes, page], [...ready, view(), published("created"), html, listed(), edit]);
      assert.equal(status, 0);
      assert.ok(argv.includes(`pr-artifact publish 101 ${page} --commit ${HEAD}`), argv.join("\n"));
    });

    test("refuses when the artifact it published is not pinned to the head, and leaves the body alone", () => {
      const { out, status, argv } = forge(["pr", "evidence", "101", notes], [...ready, view(), published("updated"), listed(STALE), edit]);
      assert.equal(status, 1);
      assert.match(out, new RegExp(`artifact 1 on #101 is not pinned to head ${HEAD}`));
      assert.ok(!argv.some((a) => a.startsWith("pr edit")));
    });

    test("falls back to the marked body section when gh pr-artifact refuses, and says why", () => {
      const refused = { when: "^pr-artifact publish", stdout: "failed\t\tverification-report\t\tcould not upsert artifact: HTTP 404\n", status: 1 };
      const { out, status, calls } = forge(["pr", "evidence", "101", notes, shot], [...ready, view(), refused, edit]);
      assert.equal(status, 0, out);
      const body = calls.find((c) => c.args[0] === "pr" && c.args[1] === "edit");
      assert.match(body.stdin, /Ran node --test: 229 pass\./);
      assert.match(body.stdin, /Checks at this head:/);
      assert.ok(body.stdin.includes(`![after.png](<${shot}>)`));
      assert.deepEqual(body.args.slice(-2), ["--attach", shot]);
      assert.match(out, /published: body/);
      assert.match(out, /help\[2\]:\n  Published to the PR body, not an artifact, because gh pr-artifact refused the report: could not upsert artifact: HTTP 404\n/);
    });

    test("an artifact saved with a failed attachment is an error, not a fallback, and the body is left alone", () => {
      const partial = { when: "^pr-artifact publish", stdout: "created\t1\tverification-report\t-\tcould not upload after.png: file too large\n", status: 1 };
      const { out, status, argv } = forge(["pr", "evidence", "101", notes, shot], [...ready, view(), partial, edit]);
      assert.equal(status, 1);
      assert.match(out, /saved artifact 1 on #101 but failed part of it: could not upload after\.png: file too large/);
      assert.ok(!argv.some((a) => a.startsWith("pr edit")));
    });

    test("an upload that saves no artifact is an error, not a refusal", () => {
      const failed = { when: "^pr-artifact publish", stdout: "failed\t\tverification-report\t-\tcould not upload after.png: HTTP 429\n", status: 1 };
      const { out, status, argv } = forge(["pr", "evidence", "101", notes, shot], [...ready, view(), failed, edit]);
      assert.equal(status, 1);
      assert.match(out, /gh pr-artifact could not publish the report: could not upload after\.png: HTTP 429/);
      assert.ok(!argv.some((a) => a.startsWith("pr edit")));
    });

    test("an image path with a space is wrapped so gh can find and rewrite it", () => {
      const spaced = join(dir, "Screen Shot 1.png");
      writeFileSync(spaced, "png");
      const { status, calls } = forge(["pr", "evidence", "101", spaced], [...ready, view(), published("created"), listed(), edit]);
      assert.equal(status, 0);
      const publish = calls.find((c) => c.args[0] === "pr-artifact" && c.args[1] === "publish");
      assert.ok(publish.stdin.includes(`![Screen Shot 1.png](<${spaced}>)`), publish.stdin);
    });

    test("falls back without calling gh pr-artifact when the extension is missing or gh is too old", () => {
      const missing = forge(["pr", "evidence", "101", notes], [ready[0], { when: "^extension list$", stdout: "" }, view(), edit]);
      assert.equal(missing.status, 0);
      assert.match(missing.out, /because the gh-pr-artifact extension is not installed \(gh extension install github\/gh-pr-artifact\)/);
      assert.ok(!missing.argv.some((a) => a.startsWith("pr-artifact")));
      const old = forge(["pr", "evidence", "101", notes], [{ when: "^--version$", stdout: "gh version 2.88.1 (2026-01-01)\n" }, ready[1], view(), edit]);
      assert.match(old.out, /because gh 2\.88\.1 is older than 2\.99\.0/);
    });

    test("an HTML page with no artifact path is refused before the body is written", () => {
      const { out, status, argv } = forge(["pr", "evidence", "101", page], [ready[0], { when: "^extension list$", stdout: "" }, view(), edit]);
      assert.equal(status, 1);
      assert.match(out, /the PR body cannot hold .*coverage\.html/);
      assert.ok(!argv.some((a) => a.startsWith("pr edit")));
    });

    test("refuses an empty body read and never writes the body", () => {
      for (const body of ["", "  \n"]) {
        const { out, status, argv } = forge(["pr", "evidence", "101", notes], [...ready, view({ body }), published("created"), listed(), edit]);
        assert.equal(status, 1);
        assert.match(out, /#101 has an empty body/);
        assert.ok(!argv.some((a) => a.startsWith("pr edit") || a.startsWith("pr-artifact")), argv.join("\n"));
      }
    });

    test("an unreadable or unsupported file is a usage error before any gh call", () => {
      const gone = forge(["pr", "evidence", "101", join(dir, "gone.png")], [...ready, view()]);
      assert.equal(gone.status, 2);
      assert.match(gone.out, /cannot read .*gone\.png: ENOENT/);
      const video = forge(["pr", "evidence", "101", join(dir, "flow.mp4")], [...ready, view()]);
      assert.match(video.out, /github takes \.md reports, \.html pages, and images as evidence/);
      assert.deepEqual([...gone.argv, ...video.argv], []);
    });

    test("capabilities show artifacts only when the extension and gh are present", () => {
      const on = forge(["--json"], [...ready, { when: "^api repos/\\{owner\\}/\\{repo\\}$", stdout: { html_url: "https://github.com/acme/widgets", full_name: "acme/widgets", default_branch: "main" } }]);
      assert.equal(JSON.parse(on.out).capabilities.artifacts, true, on.out);
      const off = forge(["--json"], [ready[0], { when: "^extension list$", stdout: "" }, { when: "^api repos/\\{owner\\}/\\{repo\\}$", stdout: { html_url: "https://github.com/acme/widgets", full_name: "acme/widgets", default_branch: "main" } }]);
      assert.equal(JSON.parse(off.out).capabilities.artifacts, false);
    });
  });

  test("issue create, comment, edit, and close replace the gh issue commands in wayfinder and issue-tracker.md", () => {
    const created = forge(["issue", "create", "--title", "Bug", "--body", "It broke", "--label", "bug"], [
      { when: "^issue create", stdout: "https://github.com/acme/widgets/issues/12\n" },
    ]);
    assert.deepEqual(created.calls[0].args, ["issue", "create", "--title", "Bug", "--body-file", "-", "--label", "bug"]);
    assert.match(created.out, /number: 12/);
    assert.equal(forge(["issue", "comment", "12", "--body", "hi"], [{ when: "^issue comment 12 --body-file -", stdout: "https://u\n" }]).status, 0);
    assert.equal(forge(["issue", "edit", "12", "--add-assignee", "@me"], [{ when: "^issue edit 12 --add-assignee @me$", stdout: "https://u\n" }]).status, 0);
    assert.equal(forge(["issue", "edit", "12", "--remove-assignee", "@me", "--remove-assignee", "octo"], [{ when: "^issue edit 12 --remove-assignee @me --remove-assignee octo$", stdout: "https://u\n" }]).status, 0);
    const closed = forge(["issue", "close", "12", "--comment", "done"], [{ when: "^issue close 12 --comment done$", stdout: "" }]);
    assert.match(closed.out, /state: closed/);
  });

  test("issue view and list replace gh issue view --json and gh issue list --json", () => {
    const issue = { number: 12, title: "Bug", state: "OPEN", author: { login: "o" }, assignees: [{ login: "a" }, { login: "b" }], labels: [{ name: "bug" }], body: "x".repeat(600), url: "https://u", comments: [{ id: "c1", author: { login: "a" }, createdAt: "t", body: "seen" }] };
    const viewed = forge(["issue", "view", "12"], [
      { when: "^issue view 12", stdout: issue },
      { when: "issues/12/comments", stdout: [[{ id: 91, user: { login: "a" }, created_at: "t", body: "seen" }]] },
    ]);
    assert.match(viewed.out, /comments: 1/);
    assert.match(viewed.out, /assignees\[2\]: a,b/);
    assert.match(viewed.argv[0], /--json number,title,state,author,assignees,labels,body,url$/);
    assert.match(viewed.out, /truncated, 600 chars total/);
    assert.match(viewed.out, /forge issue view 12 --comments/);
    const listed = forge(["issue", "list", "--label", "wayfinder:map"], [{ when: "^issue list --state open --limit 31 --json number,title,state,labels --label wayfinder:map$", stdout: [issue] }]);
    assert.match(listed.out, /issues\[1\]\{number,state,labels,title\}:\n {2}12,open,bug,Bug/);
  });

  test("issue depend replaces the blocked_by REST calls in wayfinder, and adds a blocker once", () => {
    const blockers = [[{ number: 3, state: "open", title: "Blocker" }]];
    const added = forge(["issue", "depend", "12", "--blocked-by", "4"], [
      { when: "dependencies/blocked_by\\?", replies: [{ stdout: blockers }, { stdout: [[...blockers[0], { number: 4, state: "open", title: "New" }]] }] },
      { when: "^api repos/\\{owner\\}/\\{repo\\}/issues/4$", stdout: { id: 444 } },
      { when: "^api --method POST repos/\\{owner\\}/\\{repo\\}/issues/12/dependencies/blocked_by -F issue_id=444$", stdout: {} },
    ]);
    assert.equal(added.status, 0, added.out);
    assert.match(added.out, /blockedBy: 2/);
    const again = forge(["issue", "depend", "12", "--blocked-by", "3"], [{ when: "dependencies/blocked_by\\?", stdout: blockers }]);
    assert.ok(!again.argv.some((a) => a.includes("--method POST")));
  });

  test("issue sub replaces the sub_issues REST calls in wayfinder", () => {
    const { out, argv } = forge(["issue", "sub", "12", "--add", "5"], [
      { when: "sub_issues\\?", replies: [{ stdout: [[]] }, { stdout: [[{ number: 5, state: "open", title: "Child", assignees: [] }]] }] },
      { when: "^api repos/\\{owner\\}/\\{repo\\}/issues/5$", stdout: { id: 555 } },
      { when: "--method POST", stdout: {} },
    ]);
    assert.ok(argv.includes("api --method POST repos/{owner}/{repo}/issues/12/sub_issues -F sub_issue_id=555"));
    assert.match(out, /subIssues\[1\]\{number,state,assignees,title\}:\n {2}5,open,"",Child/);
    const claimed = forge(["issue", "sub", "12", "--json"], [{ when: "sub_issues\\?", stdout: [[{ number: 5, state: "open", title: "Child", assignees: [{ login: "a" }, { login: "b" }] }]] }]);
    assert.deepEqual(JSON.parse(claimed.out).subIssues[0].assignees, ["a", "b"]);
    assert.match(forge(["issue", "sub", "12"], [{ when: "sub_issues\\?", stdout: [[{ number: 5, state: "open", title: "Child", assignees: [{ login: "a" }, { login: "b" }] }]] }]).out, /5,open,a b,Child/);
  });

  test("repo default-branch and whoami replace gh repo view and gh api user", () => {
    assert.match(forge(["repo", "default-branch"], [{ when: "^api repos/\\{owner\\}/\\{repo\\}$", stdout: { default_branch: "trunk" } }]).out, /defaultBranch: trunk/);
    assert.match(forge(["repo", "whoami"], [{ when: "^api user$", stdout: { login: "me" } }]).out, /login: me/);
  });

  describe("repo rules", () => {
    const BRANCH = "^api repos/\\{owner\\}/\\{repo\\}/branches/main$";
    const branch = (protection) => ({ when: BRANCH, stdout: { name: "main", protection } });
    const legacyOff = branch({ enabled: false, required_status_checks: { enforcement_level: "off", contexts: [] } });
    const rulesets = (rules) => ({ when: "^api --paginate --slurp repos/\\{owner\\}/\\{repo\\}/rules/branches/main\\?per_page=100$", stdout: [rules] });
    const queue = (on) => ({ when: "^api graphql [\\s\\S]*mergeQueue", stdout: { data: { repository: { mergeQueue: on ? { url: "https://x/queue" } : null } } } });
    const defaultMain = { when: "^api repos/\\{owner\\}/\\{repo\\}$", stdout: { default_branch: "main" } };
    const checks = (strict, ...names) => ({ type: "required_status_checks", parameters: { strict_required_status_checks_policy: strict, required_status_checks: names.map((context) => ({ context })) } });
    const reviews = (count) => ({ type: "pull_request", parameters: { required_approving_review_count: count } });
    const json = (rules, argv = []) => {
      const { out, status } = forge(["repo", "rules", ...argv, "--json"], rules);
      assert.equal(status, 0, out);
      return JSON.parse(out);
    };

    test("with branch protection and rulesets, it merges both into one enforced answer", () => {
      const rules = [
        defaultMain,
        branch({ enabled: true, required_status_checks: { enforcement_level: "everyone", contexts: ["ci"] } }),
        { when: "/branches/main/protection$", stdout: { required_status_checks: { strict: true, contexts: ["ci"] }, required_pull_request_reviews: { required_approving_review_count: 2 } } },
        rulesets([checks(false, "lint", "ci"), reviews(1), { type: "merge_queue", parameters: {} }]),
        queue(true),
      ];
      assert.deepEqual(json(rules), { branch: "main", enforced: "yes", requiredChecks: ["ci", "lint"], strict: true, reviews: 2, mergeQueue: true, unread: [] });
      const { out } = forge(["repo", "rules"], rules);
      assert.match(out, /^branch: main\nenforced: yes\nrequiredChecks\[2\]: ci,lint\nstrict: yes\nreviews: 2\nmergeQueue: on\nhelp\[2\]:\n {2}.*forge pr auto <number> --squash --head <verified-head>/);
    });

    test("with rulesets only, the rulesets decide", () => {
      const rules = [legacyOff, rulesets([checks(true, "build"), reviews(1)]), queue(false)];
      assert.deepEqual(json(rules, ["main"]), { branch: "main", enforced: "yes", requiredChecks: ["build"], strict: true, reviews: 1, mergeQueue: false, unread: [] });
    });

    test("with no rules, enforced is no and help says to merge directly", () => {
      const rules = [defaultMain, legacyOff, rulesets([]), queue(false)];
      assert.deepEqual(json(rules), { branch: "main", enforced: "no", requiredChecks: [], strict: false, reviews: 0, mergeQueue: false, unread: [] });
      assert.match(forge(["repo", "rules"], rules).out, /enforced: no\n[\s\S]*merge directly with forge pr merge <number> --squash --head <verified-head>/);
    });

    test("when the plan refuses rulesets with 403, enforced is unknown, exit 0, and help says to merge directly", () => {
      const refused = { when: "rules/branches/main", status: 1, stderr: "gh: Upgrade to GitHub Pro or make this repository public to enable this feature. (HTTP 403)\n" };
      const rules = [defaultMain, legacyOff, refused, queue(false)];
      assert.deepEqual(json(rules), { branch: "main", enforced: "unknown", requiredChecks: [], strict: null, reviews: null, mergeQueue: false, unread: ["rulesets: Upgrade to GitHub Pro or make this repository public to enable this feature. (HTTP 403)"] });
      const { out, status } = forge(["repo", "rules"], rules);
      assert.equal(status, 0);
      assert.match(out, /enforced: unknown\n[\s\S]*strict: unknown\nreviews: unknown\n[\s\S]*unread\[1\]:[\s\S]*help\[1\]:\n {2}.*merge directly with forge pr merge <number> --squash --head <verified-head>/);
    });

    test("without admin, legacy required checks still show, and only strict and reviews are unknown", () => {
      const rules = [
        branch({ enabled: true, required_status_checks: { enforcement_level: "non_admins", contexts: ["build"] } }),
        { when: "/branches/main/protection$", status: 1, stderr: "gh: Not Found (HTTP 404)\n" },
        rulesets([]),
        queue(false),
      ];
      const got = json(rules, ["main"]);
      assert.deepEqual([got.enforced, got.requiredChecks, got.strict, got.reviews], ["yes", ["build"], null, null]);
      assert.match(got.unread[0], /^branch protection is on but could not be read/);
    });

    test("a 404 that says the branch is not protected is a read, not a refusal", () => {
      const rules = [branch({ enabled: true, required_status_checks: { enforcement_level: "off", contexts: [] } }), { when: "/branches/main/protection$", status: 1, stderr: "gh: Branch not protected (HTTP 404)\n" }, rulesets([]), queue(false)];
      assert.deepEqual(json(rules, ["main"]), { branch: "main", enforced: "no", requiredChecks: [], strict: false, reviews: 0, mergeQueue: false, unread: [] });
    });

    test("a rate limit is an error, not an unknown answer", () => {
      const { out, status } = forge(["repo", "rules", "main"], [legacyOff, { when: "rules/branches", status: 1, stderr: "gh: API rate limit exceeded for user. (HTTP 403)\n" }, queue(false)]);
      assert.equal(status, 1);
      assert.match(out, /code: RATE_LIMITED/);
    });

    test("help arms forge pr auto only on enforced, strict and nothing unread, and never says merge directly with a merge queue on", () => {
      const legacyOnNoChecks = branch({ enabled: true, required_status_checks: { enforcement_level: "off", contexts: [] } });
      const protectionHidden = { when: "/branches/main/protection$", status: 1, stderr: "gh: Not Found (HTTP 404)\n" };
      const cases = [
        ["enforced and strict, queue off", [legacyOff, rulesets([checks(true, "build")]), queue(false)], "arm"],
        ["enforced and strict, queue on", [legacyOff, rulesets([checks(true, "build")]), queue(true)], "arm"],
        ["enforced, not strict, queue off", [legacyOff, rulesets([checks(false, "build")]), queue(false)], "direct"],
        ["enforced, not strict, queue on", [legacyOff, rulesets([checks(false, "build")]), queue(true)], "stop"],
        ["enforced and strict, protection unread", [legacyOnNoChecks, protectionHidden, rulesets([checks(true, "build")]), queue(false)], "direct"],
        ["no rules, queue on", [legacyOff, rulesets([]), queue(true)], "stop"],
      ];
      for (const [name, rules, want] of cases) {
        const help = forge(["repo", "rules", "main"], rules).out.split("help[")[1];
        assert.equal(/forge pr auto/.test(help), want === "arm", `${name}: ${help}`);
        assert.equal(/merge directly/.test(help), want === "direct", `${name}: ${help}`);
        assert.equal(/stop and report the unmet gate/.test(help), want === "stop", `${name}: ${help}`);
      }
    });

    test("a missing branch is NOT_FOUND, exit 1", () => {
      const { out, status } = forge(["repo", "rules", "nope"], [{ when: "branches/nope$", status: 1, stderr: "gh: Branch not found (HTTP 404)\n" }]);
      assert.equal(status, 1);
      assert.match(out, /error: branch nope does not exist\ncode: NOT_FOUND\nhelp\[2\]:\n {2}forge repo default-branch/);
    });

    test("a branch name with a slash reaches gh encoded", () => {
      const { argv } = forge(["repo", "rules", "feat/x", "--json"], [{ when: "branches/feat%2Fx$", stdout: { protection: { enabled: false } } }, { when: "rules/branches/feat%2Fx", stdout: [[]] }, queue(false)]);
      assert.ok(argv.some((a) => a.includes("-f branch=feat/x")), argv.join("\n"));
    });
  });

  test("--repo points every call at another repository", () => {
    const { calls } = forge(["pr", "view", "1", "--repo", "other/thing"], [{ when: "^pr view", stdout: PR }, ROLE]);
    assert.equal(calls[0].repo, "github.com/other/thing");
  });

  test("--repo with a host points gh at that host", () => {
    const { calls } = forge(["pr", "view", "1", "--repo", "GHE.example.com/other/thing"], [{ when: "^pr view", stdout: PR }, ROLE]);
    assert.equal(calls[0].repo, "ghe.example.com/other/thing");
    assert.equal(calls[0].host, "ghe.example.com");
  });

  test("with an ssh Host alias as the origin host, gh gets the server the alias names, as gh resolves it", () => {
    const sshHosts = { "github-alias": "github.com", "ghe-alias": "ghe.example.com" };
    const rules = [{ when: "^pr view", stdout: PR }, ROLE, { when: "^api user$", stdout: { login: "me" } }];
    const cases = [
      ["git@github-alias:acme/widgets.git", ["repo", "whoami"], "github.com", null],
      ["git@ghe-alias:acme/widgets.git", ["repo", "whoami"], "ghe.example.com", null],
      ["git@github-alias:acme/widgets.git", ["pr", "view", "1", "--repo", "other/thing"], "github.com", "github.com/other/thing"],
    ];
    for (const [remote, argv, host, repo] of cases) {
      const { status, out, calls } = forge(argv, rules, { remote, sshHosts });
      assert.equal(status, 0, out);
      assert.deepEqual(calls.map((c) => c.host), calls.map(() => host), `${remote} ${argv.join(" ")}`);
      if (repo) assert.equal(calls[0].repo, repo);
    }
  });

  test("the forge's host replaces a GH_HOST inherited from the shell", () => {
    const { calls } = forge(["repo", "whoami"], [{ when: "^api user$", stdout: { login: "me" } }], { env: { GH_HOST: "ghe.example.com" } });
    assert.equal(calls[0].host, "github.com");
  });

  test("a configured host the origin remote does not match is sent as GH_HOST", () => {
    const { calls } = forge(["repo", "whoami"], [{ when: "^api user$", stdout: { login: "me" } }], {
      remote: "git@github-alias:acme/widgets.git",
      config: { forge: { type: "github", host: "github.com" } },
    });
    assert.equal(calls[0].host, "github.com");
  });

  test("in a fork checkout gh picks the repository, so forge reaches the same PR as gh pr view", () => {
    const fork = { remote: "https://github.com/me/widgets.git", upstream: "https://github.com/acme/widgets.git" };
    const viewed = forge(["pr", "view"], [{ when: "^pr view --json", stdout: PR }, ROLE], fork);
    assert.equal(viewed.status, 0, viewed.out);
    assert.equal(viewed.calls[0].repo, "");
    const listed = forge(["pr", "list", "--head", "feat/widgets"], [{ when: "^pr list", stdout: [] }], fork);
    assert.equal(listed.calls[0].repo, "");
    const depended = forge(["issue", "depend", "12"], [{ when: "dependencies/blocked_by", stdout: [[]] }], fork);
    assert.deepEqual(depended.argv, ["api --paginate --slurp repos/{owner}/{repo}/issues/12/dependencies/blocked_by?per_page=100"]);
    assert.equal(depended.calls[0].repo, "");
  });

  test("pr list and issue list ask for one more than the limit, and say when more exist", () => {
    const row = (number) => ({ number, title: "t", state: "OPEN", isDraft: false, author: { login: "o" }, headRefName: "b", headRefOid: HEAD, labels: [] });
    const capped = forge(["pr", "list", "--limit", "2"], [{ when: "^pr list --state open --limit 3 ", stdout: [row(1), row(2), row(3)] }]);
    assert.match(capped.out, /^count: "2 \(limit reached, more exist\)"\nprs\[2\]/);
    assert.match(capped.out, /repeat the command with a larger --limit, such as --limit 4/);
    const json = JSON.parse(forge(["pr", "list", "--limit", "2", "--json"], [{ when: "^pr list", stdout: [row(1), row(2), row(3)] }]).out);
    assert.deepEqual([json.prs.length, json.more], [2, true]);
    const exact = forge(["pr", "list", "--limit", "2"], [{ when: "^pr list", stdout: [row(1), row(2)] }]);
    assert.match(exact.out, /^count: 2\n/);
    assert.doesNotMatch(exact.out, /more exist/);
    const issues = forge(["issue", "list"], [{ when: "^issue list --state open --limit 31 ", stdout: Array.from({ length: 31 }, (_, i) => row(i + 1)) }]);
    assert.match(issues.out, /^count: "30 \(limit reached, more exist\)"/);
    assert.match(issues.out, /--limit 60/);
  });

  test("every list verb prints --json as one object that names its array", () => {
    const thread = { id: "T1", isResolved: false, path: "a.js", line: 3, originalLine: 3, comments: { totalCount: 1, nodes: [{ author: { login: "r" }, body: "b" }] } };
    const cases = [
      [["pr", "list"], [{ when: "^pr list", stdout: [] }], "prs"],
      [["issue", "list"], [{ when: "^issue list", stdout: [] }], "issues"],
      [["pr", "comments", "7"], [{ when: "comments", stdout: [[]] }], "comments"],
      [["pr", "threads", "7"], [{ when: "^api graphql", stdout: [{ data: { repository: { pullRequest: { reviewThreads: { nodes: [thread] } } } } }] }], "threads"],
      [["pr", "checks", "7"], [{ when: "^pr checks", stdout: [] }], "checks"],
      [["pr", "reviews", "7"], [{ when: "reviews", stdout: [[]] }], "reviews"],
      [["issue", "depend", "7"], [{ when: "blocked_by", stdout: [[]] }], "blockers"],
      [["issue", "sub", "7"], [{ when: "sub_issues", stdout: [[]] }], "subIssues"],
    ];
    for (const [argv, rules, field] of cases) {
      const { out, status } = forge([...argv, "--json"], rules);
      assert.equal(status, 0, out);
      const data = JSON.parse(out);
      assert.ok(!Array.isArray(data) && Array.isArray(data[field]), `${argv.join(" ")} --json: ${out}`);
    }
  });

  test("errors gh gives without a next step get one", () => {
    const missing = forge(["pr", "view"], [{ when: "^pr view", status: 1, stderr: 'no pull requests found for branch "feat/x"' }]);
    assert.equal(missing.status, 1);
    assert.match(missing.out, /code: NOT_FOUND\nhelp\[2\]:\n {2}forge pr list --state all\n {2}Pass --repo <owner\/name>/);
    const thread = forge(["pr", "reply", "7", "PRRT_bogus", "--body", "x"], [{ when: "^api graphql", status: 1, stderr: "gh: Could not resolve to a node with the global id of 'PRRT_bogus'" }]);
    assert.match(thread.out, /error: review thread PRRT_bogus does not exist\ncode: NOT_FOUND\nhelp\[2\]:\n {2}forge pr threads 7/);
    const detached = forge(["pr", "view"], [{ when: "^pr view", status: 1, stderr: "could not determine current branch: failed to run git: not on any branch" }]);
    assert.equal(detached.status, 2);
    assert.match(detached.out, /error: "HEAD is not on a branch, so gh cannot tell which branch you mean"\ncode: USAGE\nhelp\[1\]:\n {2}Check out a branch, or pass the branch or PR number explicitly/);
  });

  test("with --json an error prints as one JSON object, with the same exit code", () => {
    const auth = forge(["pr", "view", "1", "--json"], [{ when: ".", status: 4, stderr: "please run:  gh auth login" }]);
    assert.equal(auth.status, 1);
    assert.deepEqual(JSON.parse(auth.out), { error: "gh is not signed in", code: "AUTH", help: ["Run gh auth login"] });
    const usage = forge(["pr", "merge", "1", "--squash", "--json"]);
    assert.equal(usage.status, 2);
    assert.equal(JSON.parse(usage.out).error, "--head is required");
    const unreadable = JSON.parse(forge(["pr", "comment", "1", "--body-file", "/nonexistent", "--json"]).out);
    assert.ok(unreadable.help.length > 0);
    const badRepo = forge(["pr", "view", "1", "--repo", "bad"]);
    assert.match(badRepo.out, /code: USAGE\nhelp\[1\]:/);
    const flag = forge(["pr", "view", "--bogus", "--json"]);
    assert.equal(flag.status, 2);
    assert.equal(JSON.parse(flag.out).code, "USAGE");
  });

  test("gh errors become one definitive error line with a next step", () => {
    const { out, status } = forge(["pr", "view", "1"], [{ when: ".", status: 4, stderr: "To get started with GitHub CLI, please run:  gh auth login" }]);
    assert.equal(status, 1);
    assert.match(out, /error: gh is not signed in\ncode: AUTH\nhelp\[1\]:\n {2}Run gh auth login/);
  });

  test("a missing gh is a definitive error, not a crash", () => {
    const { out, status } = forge(["repo", "whoami"], [], { withGh: false });
    assert.equal(status, 1);
    assert.match(out, /code: FORGE_CLI_MISSING/);
  });

  test("forge run through a symlink still runs and prints", () => {
    const link = join(root, "forge-link.mjs");
    symlinkSync(CLI, link);
    const result = spawnSync(process.execPath, [link, "pr", "--help"], { encoding: "utf8" });
    assert.equal(result.status, 0);
    assert.match(result.stdout, /pr view/);
  });

  test("importing forge.mjs when argv[1] is not a file loads the module and runs nothing", () => {
    const script = `const m = await import(${JSON.stringify(CLI)}); console.log(typeof m.openForge, typeof m.invoke);`;
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", script, "not-a-file"], { encoding: "utf8" });
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "function function\n");
  });

  const target = (fullName, defaultBranch = "main") => ({ when: "^api repos/\\{owner\\}/\\{repo\\}$", stdout: { full_name: fullName, html_url: `https://github.com/${fullName}`, default_branch: defaultBranch } });

  test("forge with no arguments shows the repository every verb acts on and where to go next", () => {
    const { out, status } = forge([], [target("acme/widgets")]);
    assert.equal(status, 0);
    assert.match(out, /forge:\n {2}type: github\n {2}host: github.com\n {2}repo: github.com\/acme\/widgets\ncapabilities:/);
    assert.match(out, /help\[\d\]:\n {2}Every verb acts on github.com\/acme\/widgets. Pass --repo <owner\/name> to act on another repository\n {2}forge pr list/);
  });

  test("in a fork checkout the home view names gh's pick as the target and origin beside it", () => {
    const fork = { remote: "https://github.com/me/widgets.git", upstream: "https://github.com/acme/widgets.git" };
    const text = forge([], [target("acme/widgets")], fork);
    assert.match(text.out, /repo: github.com\/acme\/widgets\n {2}origin: github.com\/me\/widgets\n/);
    const json = JSON.parse(forge(["--json"], [target("acme/widgets")], fork).out);
    assert.deepEqual(json.forge, { type: "github", host: "github.com", repo: "github.com/acme/widgets", origin: "github.com/me/widgets" });
    assert.match(json.help[0], /^Every verb acts on github.com\/acme\/widgets/);
  });

  test("forge --repo shows the pinned target, reached through the same GH_REPO as every verb", () => {
    const { out, calls } = forge(["--repo", "me/widgets"], [target("me/widgets")], { upstream: "https://github.com/acme/widgets.git" });
    assert.equal(calls[0].repo, "github.com/me/widgets");
    assert.match(out, /repo: github.com\/me\/widgets\n {2}origin: github.com\/acme\/widgets\n/);
  });

  test("--repo on another host keeps origin on its own host", () => {
    const rules = [{ when: "^api repos/", stdout: { full_name: "c/d", html_url: "https://ghe.example.com/c/d", default_branch: "main" } }];
    const { out, calls } = forge(["repo", "view", "--repo", "ghe.example.com/c/d", "--json"], rules);
    assert.equal(calls[0].host, "ghe.example.com");
    assert.deepEqual(JSON.parse(out), { repo: "ghe.example.com/c/d", origin: "github.com/acme/widgets", defaultBranch: "main" });
    assert.equal(JSON.parse(forge(["--repo", "ghe.example.com/c/d", "--json"], rules).out).forge.host, "ghe.example.com");
  });

  test("repo view prints origin only when it is not the target", () => {
    assert.equal(forge(["repo", "view"], [target("acme/widgets", "trunk")]).out, "repo: github.com/acme/widgets\ndefaultBranch: trunk\nhelp[1]:\n  Every verb acts on github.com/acme/widgets. Pass --repo <owner/name> to act on another repository\n");
    assert.match(forge(["repo", "view"], [target("acme/widgets")], { remote: null, upstream: "https://github.com/acme/widgets.git" }).out, /origin: none/);
  });

  test("with no repository to resolve, forge says so and how to fix it, exit 2", () => {
    const { out, status } = forge([], [{ when: "^api repos/", status: 1, stderr: "no git remotes found\n" }], { remote: null });
    assert.equal(status, 2);
    assert.match(out, /error: "this checkout has no git remotes, so there is no repository to act on"\ncode: USAGE\nhelp\[2\]:\n {2}Add the remote with git remote add origin <url>\n {2}Or pass --repo <owner\/name>/);
  });

  test("the home view rejects flags other than --repo and --json, exit 2", () => {
    const { out, status } = forge(["--repo", "c/d", "pr", "list"]);
    assert.equal(status, 2);
    assert.match(out, /code: USAGE\nhelp\[2\]:\n {2}Put --repo and --json after the verb, as in forge pr list --repo <owner\/name>/);
  });
});

describe("passthrough verbs", { skip }, () => {
  const landing = {
    data: {
      repository: {
        pullRequest: {
          id: "PR_1", state: "OPEN", headRefOid: HEAD, baseRefName: "main", baseRefOid: "b0",
          baseRef: { target: { oid: "b1" } }, autoMergeRequest: null, mergeQueueEntry: null, mergeCommit: null,
        },
      },
    },
  };

  test("pr landing <number> inspects the PR in the repository gh picks, which in a fork checkout is not origin", () => {
    const { out, status, argv } = forge(["pr", "landing", "7"], [
      { when: "^repo view", stdout: { nameWithOwner: "upstream/widgets" } },
      { when: "^api graphql", stdout: landing },
    ]);
    assert.equal(status, 0);
    assert.equal(argv[0], "repo view --json nameWithOwner");
    assert.match(argv[1], /owner=upstream -f repo=widgets -F pr=7$/);
    const result = JSON.parse(out);
    assert.equal(result.kind, "inspected");
    assert.deepEqual(result.record.revision.context, { owner: "upstream", repo: "widgets", number: 7 });
  });

  test("pr landing sends every gh call to the forge's host, not a GH_HOST inherited from the shell", () => {
    const { status, calls } = forge(["pr", "landing", "7"], [
      { when: "^repo view", stdout: { nameWithOwner: "acme/widgets" } },
      { when: "^api graphql", stdout: landing },
    ], { env: { GH_HOST: "ghe.example.com" } });
    assert.equal(status, 0);
    assert.deepEqual(calls.map((c) => [c.host, c.prompt]), [["github.com", "1"], ["github.com", "1"]]);
  });

  test("pr landing exits 1 when the forge read fails, as ship-pr does", () => {
    const { out, status } = forge(["pr", "landing", "7", "--repo", "acme/widgets"], [{ when: ".", stderr: "HTTP 502", status: 1 }]);
    assert.equal(status, 1);
    assert.equal(JSON.parse(out).kind, "unavailable");
  });

  test("pr landing gives forge's usage error when gh cannot name the repository", () => {
    const { out, status } = forge(["pr", "landing", "7"], [{ when: "^repo view", stderr: "No default remote repository has been set", status: 1 }]);
    assert.equal(status, 2);
    assert.match(out, /^error: this checkout has several remotes/);
  });

  test("pr watch passes the watcher's own exit code through", () => {
    const { status, calls } = forge(["pr", "watch", "7", "--stack-prs", "7"]);
    assert.equal(status, 64);
    assert.deepEqual(calls, []);
  });
});

describe("a GitLab origin", { skip }, () => {
  test("says forge supports only GitHub and Forgejo and names the fallback, not a forge key to fix", () => {
    const { out, status, calls } = forge(["pr", "list", "--json"], [], { remote: "https://gitlab.com/team/app.git" });
    assert.equal(status, 1);
    assert.deepEqual(calls, []);
    const error = JSON.parse(out);
    assert.equal(error.code, "CONFIG");
    assert.match(error.error, /forge supports only GitHub and Forgejo/);
    assert.match(error.help[0], /local markdown tracker/);
    assert.ok(!error.help.some((line) => line.startsWith("Fix the forge key")), out);
  });
});

describe("a host forge took for GitHub Enterprise", { skip }, () => {
  const selfHosted = { remote: "https://git.example.org/team/app.git" };
  const forgejoKey = 'add {"forge":{"type":"forgejo","host":"git.example.org"}} to .agents/pdstack.json';

  test("names the forge key, not the checkout, when gh finds no repository there", () => {
    const { out, status } = forge(["repo", "view"], [{ when: "^api", stderr: "failed to run git: fatal: not a git repository\n", status: 1 }], selfHosted);
    assert.equal(status, 1);
    assert.match(out, /code: CONFIG/);
    assert.match(out, /git\.example\.org did not answer as GitHub; forge took it for GitHub Enterprise because no forge key names its forge/);
    assert.ok(out.includes(forgejoKey), out);
    assert.doesNotMatch(out, /Run forge inside the repository's checkout/);
  });

  test("names the forge key when the host answers with a web page", () => {
    const { out, status } = forge(["repo", "view"], [{ when: "^api", stdout: "<!DOCTYPE html>\n<html></html>\n" }], selfHosted);
    assert.equal(status, 1);
    assert.match(out, /code: CONFIG/);
    assert.match(out, /gh printed something other than JSON: <!DOCTYPE html>/);
    assert.ok(out.includes(forgejoKey), out);
  });

  test("keeps gh's answer and adds the forge key hint to an error from the forge itself", () => {
    const { out } = forge(["pr", "view", "7"], [{ when: "^pr view", stderr: "HTTP 401: Bad credentials\n", status: 1 }], selfHosted);
    assert.match(out, /code: AUTH/);
    assert.ok(out.includes(forgejoKey), out);
  });

  test("keeps gh's own error for a GitHub Enterprise answer, such as a detached HEAD, and adds the forge key hint last", () => {
    const { out } = forge(["pr", "merge", "7", "--squash", "--head", HEAD], [{ when: "^pr merge", stderr: "X Pull request #7 is not mergeable: the merge commit cannot be cleanly created.\n", status: 1 }], selfHosted);
    assert.doesNotMatch(out, /code: CONFIG|did not answer as GitHub/);
    assert.ok(out.trimEnd().endsWith(forgejoKey), out);
  });

  test("names the forge key when a Forgejo server refuses gh's GraphQL call", () => {
    const stderr = "HTTP 405: 405 Method Not Allowed (https://git.example.org/api/graphql)\n";
    for (const argv of [["pr", "view", "1"], ["pr", "view", "1", "--repo", "git.example.org/team/app"]]) {
      const { out } = forge(argv, [{ when: "^pr view", stderr, status: 1 }], selfHosted);
      assert.match(out, /code: CONFIG/, argv.join(" "));
      assert.ok(out.includes(forgejoKey), out);
    }
  });

  test("gives an error that GitHub Enterprise could give the same code, message, and hints as on github.com, plus the forge key hint", () => {
    const errors = {
      "a missing PR": [["pr", "view", "7"], "^pr view", "HTTP 404: Not Found (https://api.example/graphql)\n"],
      "a merge conflict": [["pr", "merge", "7", "--squash", "--head", HEAD], "^pr merge", "X Pull request #7 is not mergeable: the merge commit cannot be cleanly created.\n"],
      "bad credentials": [["pr", "view", "7"], "^pr view", "HTTP 401: Bad credentials\n"],
      "a server that is down": [["pr", "view", "7"], "^pr view", "error connecting to git.example.org\n"],
    };
    const hint = `If git.example.org runs Forgejo, ${forgejoKey}`;
    for (const [name, [argv, when, stderr]] of Object.entries(errors)) {
      const run = (options) => JSON.parse(forge([...argv, "--json"], [{ when, stderr, status: 1 }], options).out);
      const onGithub = run({});
      const onGuess = run(selfHosted);
      assert.ok(onGithub.help.length > 0, name);
      assert.deepEqual(onGuess, { ...onGithub, help: [...onGithub.help, hint] }, name);
    }
  });

  test("names the real host under --repo host/owner/name, so no guess applies", () => {
    const { out } = forge(["repo", "view", "--repo", "github.com/o/r"], [{ when: "^api", stderr: "error connecting to api.github.com\n", status: 1 }], selfHosted);
    assert.doesNotMatch(out, /forge key|did not answer/);
  });

  test("leaves a configured host's errors alone", () => {
    const config = { forge: { type: "github", host: "git.example.org" } };
    const { out } = forge(["repo", "view"], [{ when: "^api", stderr: "failed to run git: fatal: not a git repository\n", status: 1 }], { ...selfHosted, config });
    assert.match(out, /code: USAGE/);
    assert.doesNotMatch(out, /forge key/);
  });
});
