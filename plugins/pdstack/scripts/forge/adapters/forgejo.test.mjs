import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadForge } from "../config.mjs";
import { EVIDENCE_END, EVIDENCE_START } from "../evidence.mjs";
import { invoke, openForge } from "../forge.mjs";
import { FIXTURES, checkout, fakeForgejo, recorded, runNode } from "../test/forgejo/fake.mjs";

const CLI = fileURLToPath(new URL("../forge.mjs", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "forge-forgejo-"));
after(() => rmSync(root, { recursive: true, force: true }));

const F = FIXTURES.forgejo17;
const HEAD = F["pull.open"].body.head.sha;
const MERGED_HEAD = F["pull.merged"].body.head.sha;
const STALE = "0".repeat(40);

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const at = (method, path, answer, repo = "forge/fixture") => [method, new RegExp(`^/api/v1/repos/${escape(repo)}${escape(path)}(?:[?&].*)?$`), answer];
const top = (method, path, answer) => [method, new RegExp(`^/api/v1${escape(path)}(?:[?&].*)?$`), answer];

const viewRoutes = (pull = recorded("pull.open")) => [
  at("GET", "/pulls/1", pull),
  at("GET", "/pulls/1/reviews", recorded("reviews")),
  at("GET", `/commits/${pull.body.head.sha}/status`, recorded("status")),
];

async function forge(argv, routes, { checkoutOptions, env, input, cwd } = {}) {
  const fake = await fakeForgejo(routes);
  try {
    const dir = cwd ?? (await checkout(root, fake, checkoutOptions));
    const result = await runNode(CLI, argv, { cwd: dir, tokenHost: fake.host, env, input });
    return { ...result, calls: fake.calls, web: fake.web, dir };
  } finally {
    await fake.close();
  }
}

const sent = (calls, method, pathPart) => calls.filter((c) => c.method === method && c.path.includes(pathPart));

describe("forge CLI on Forgejo", () => {
  test("pr view prints state, head, base, checks from the head's commit statuses, review, and mergeable", async () => {
    const { out, status, calls } = await forge(["pr", "view", "1"], viewRoutes());
    assert.equal(status, 0, out);
    assert.match(out, /^ {2}state: open$/m);
    assert.match(out, new RegExp(`^  head: feat/one ${HEAD}$`, "m"));
    assert.match(out, /^ {2}base: main$/m);
    assert.match(out, /^ {2}checks: "2 passed, 1 failed, 3 total"$/m);
    assert.match(out, /^ {2}review: none$/m);
    assert.match(out, /^ {2}mergeable: no$/m);
    assert.equal(calls[0].auth, "token test-token");
  });

  test("pr view --json prints the forge-neutral shape the scripts read", async () => {
    const { out, status } = await forge(["pr", "view", "2", "--json"], [
      at("GET", "/pulls/2", recorded("pull.merged")),
      at("GET", "/pulls/2/reviews", { status: 200, body: [] }),
      at("GET", `/commits/${MERGED_HEAD}/status`, { status: 200, body: { statuses: [], total_count: 0 } }),
    ]);
    assert.equal(status, 0, out);
    const pr = JSON.parse(out);
    assert.equal(pr.state, "merged");
    assert.equal(pr.head.ref, "feat/two");
    assert.equal(pr.head.repo, F["pull.merged"].body.head.repo.full_name);
    assert.equal(pr.mergeCommit, F["pull.merged"].body.merge_commit_sha);
    assert.equal(pr.crossRepository, false);
    assert.equal(pr.url.endsWith("/forge/fixture/pulls/2"), true);
  });

  test("pr view with no number finds the open PR for the current branch", async () => {
    const fake = await fakeForgejo([at("GET", "/pulls?state=open", { status: 200, body: [F["pull.open"].body] }), ...viewRoutes()]);
    try {
      const dir = await checkout(root, fake, { branch: "feat/one" });
      const { out, status } = await runNode(CLI, ["pr", "view"], { cwd: dir, tokenHost: fake.host });
      assert.equal(status, 0, out);
      assert.match(out, /^ {2}number: 1$/m);
    } finally {
      await fake.close();
    }
  });

  test("pr view shows changes requested when a reviewer's latest review asks for changes", async () => {
    const review = (id, login, state, dismissed = false) => ({ ...F.reviews.body[0], id, state, dismissed, user: { login } });
    const reviews = { status: 200, body: [review(1, "ana", "APPROVED"), review(2, "bo", "REQUEST_CHANGES"), review(3, "cy", "REQUEST_CHANGES", true)] };
    const { out } = await forge(["pr", "view", "1"], [at("GET", "/pulls/1/reviews", reviews), ...viewRoutes()]);
    assert.match(out, /^ {2}review: changes_requested$/m);
  });

  test("pr checks lists failing checks first, names Actions jobs, and links them on the server, exit 0", async () => {
    const { out, status, web } = await forge(["pr", "checks", "1"], [...viewRoutes(), top("GET", "/version", recorded("version"))]);
    assert.equal(status, 0, out);
    assert.match(out, /checks: "2 passed, 1 failed, 3 total"/);
    assert.match(out, new RegExp(`^  test \\(pull_request\\),"",fail,"${escape(web)}/forge/fixture/actions/runs/1/jobs/1"$`, "m"));
    assert.doesNotMatch(out, /ci\/manual/);
  });

  test("pr checks with a failing check hints --logs only on a server that serves job logs", async () => {
    for (const full of [[], ["--full"]]) {
      const v17 = await forge(["pr", "checks", "1", ...full], [...viewRoutes(), top("GET", "/version", recorded("version"))]);
      assert.equal(v17.status, 0, v17.out);
      assert.match(v17.out, /^ {2}forge pr checks 1 --logs$/m);
      const v15 = await forge(["pr", "checks", "1", ...full], [...viewRoutes(), top("GET", "/version", recorded("version", undefined, "forgejo15"))]);
      assert.equal(v15.status, 0, v15.out);
      assert.doesNotMatch(v15.out, /--logs/);
      assert.match(v15.out, /^ {2}Open the failing check's link from forge pr checks 1 --full$/m);
    }
  });

  test("pr checks --logs on Forgejo 17 prints the failed Actions job's log", async () => {
    const { out, status, calls } = await forge(["pr", "checks", "1", "--logs"], [
      ...viewRoutes(),
      top("GET", "/version", recorded("version")),
      at("GET", "/actions/runs", recorded("actions.runs")),
      at("GET", "/actions/runs/1/jobs", recorded("actions.jobs")),
      at("GET", "/actions/jobs/2/logs", recorded("actions.log")),
    ]);
    assert.equal(status, 0, out);
    assert.match(out, /^log: test \(pull_request\)$/m);
    assert.match(out, /^assert failed: expected 2 got 3$/m);
    assert.equal(sent(calls, "GET", "/actions/jobs/1/logs").length, 0);
  });

  test("pr checks --logs on Forgejo 15 is refused with the fallback, since 15 has no job log API", async () => {
    const { out, status } = await forge(["pr", "checks", "1", "--logs"], [...viewRoutes(), top("GET", "/version", recorded("version", undefined, "forgejo15"))]);
    assert.equal(status, 1);
    assert.match(out, /error: "forgejo 15 cannot pr checks --logs/);
    assert.match(out, /code: UNSUPPORTED/);
    assert.match(out, /Open the check's link/);
  });

  test("bare forge shows ciLogs false on Forgejo 15 and true on 17", async () => {
    for (const [server, expected] of [["forgejo15", "false"], ["forgejo17", "true"]]) {
      const { out, status } = await forge([], [at("GET", "", recorded("repo")), top("GET", "/version", recorded("version", undefined, server))]);
      assert.equal(status, 0, out);
      assert.match(out, new RegExp(`^  ciLogs: ${expected}$`, "m"), server);
      assert.match(out, /^ {2}autoMergeHeadGuard: false$/m);
    }
  });

  test("pr merge --head sends head_commit_id, so Forgejo merges only that head", async () => {
    const merged = recorded("pull.merged", { number: 1 });
    const { out, status, calls } = await forge(["pr", "merge", "1", "--squash", "--head", MERGED_HEAD], [
      at("GET", "/pulls/1", [recorded("pull.open", { head: { ...F["pull.open"].body.head, sha: MERGED_HEAD } }), merged]),
      at("POST", "/pulls/1/merge", { status: 200, body: null }),
    ]);
    assert.equal(status, 0, out);
    assert.deepEqual(sent(calls, "POST", "/pulls/1/merge")[0].body, { Do: "squash", head_commit_id: MERGED_HEAD });
    assert.match(out, /^ {2}status: merged$/m);
    assert.match(out, /^ {2}already: false$/m);
  });

  test("pr merge that Forgejo answers 200 but that reads back open is MERGE_NOT_PROVEN, exit 1", async () => {
    const { out, status } = await forge(["pr", "merge", "1", "--squash", "--head", HEAD], [at("GET", "/pulls/1", recorded("pull.open")), at("POST", "/pulls/1/merge", { status: 200, body: null })]);
    assert.equal(status, 1, out);
    assert.match(out, /code: MERGE_NOT_PROVEN/);
    assert.match(out, /reads open, not merged/);
    assert.match(out, /forge pr view 1/);
    assert.doesNotMatch(out, /status: open/);
  });

  test("pr merge with a stale head is refused with HEAD_MOVED from Forgejo's 409, exit 1", async () => {
    const { out, status } = await forge(["pr", "merge", "1", "--squash", "--head", STALE], [at("GET", "/pulls/1", recorded("pull.open")), at("POST", "/pulls/1/merge", recorded("merge.stale"))]);
    assert.equal(status, 1);
    assert.match(out, /code: HEAD_MOVED/);
    assert.match(out, /forge pr view 1/);
  });

  test("pr merge retries while Forgejo answers 405 try again later, with the same head each time", async () => {
    const later = { status: 405, body: { message: "Please try again later" } };
    const { out, status, calls } = await forge(["pr", "merge", "1", "--rebase", "--head", HEAD], [
      at("GET", "/pulls/1", [recorded("pull.open"), recorded("pull.merged", { number: 1, head: F["pull.open"].body.head })]),
      at("POST", "/pulls/1/merge", [later, later, { status: 200, body: null }]),
    ]);
    assert.equal(status, 0, out);
    const posts = sent(calls, "POST", "/pulls/1/merge");
    assert.equal(posts.length, 3);
    assert.ok(posts.every((p) => p.body.head_commit_id === HEAD && p.body.Do === "rebase"));
  });

  test("pr merge does not retry a 405 that is a refusal, such as a draft", async () => {
    const { out, status, calls } = await forge(["pr", "merge", "1", "--squash", "--head", HEAD], [at("GET", "/pulls/1", recorded("pull.open")), at("POST", "/pulls/1/merge", recorded("merge.draft"))]);
    assert.equal(status, 1);
    assert.match(out, /Work in progress PRs cannot be merged/);
    assert.equal(sent(calls, "POST", "/pulls/1/merge").length, 1);
  });

  test("pr merge on a PR merged at that head succeeds without merging again, and a different head is refused", async () => {
    const routes = [at("GET", "/pulls/2", recorded("pull.merged"))];
    const same = await forge(["pr", "merge", "2", "--squash", "--head", MERGED_HEAD], routes);
    assert.equal(same.status, 0, same.out);
    assert.match(same.out, /^ {2}already: true$/m);
    assert.equal(sent(same.calls, "POST", "/merge").length, 0);
    const other = await forge(["pr", "merge", "2", "--squash", "--head", STALE], routes);
    assert.equal(other.status, 1);
    assert.match(other.out, /code: HEAD_MOVED/);
  });

  test("pr auto is refused before any request, and points to a guarded direct merge", async () => {
    const { out, status, calls } = await forge(["pr", "auto", "1", "--squash", "--head", HEAD], []);
    assert.equal(status, 1);
    assert.match(out, /error: "forgejo cannot pr auto: no autoMergeHeadGuard"/);
    assert.match(out, /forge pr merge <number> --squash --head <sha>/);
    assert.equal(calls.length, 0);
  });

  test("pr cancel-auto is refused before any request, and points to the landing cancel path", async () => {
    const { out, status, calls } = await forge(["pr", "cancel-auto", "1"], []);
    assert.equal(status, 1);
    assert.match(out, /error: "forgejo cannot pr cancel-auto: no autoMergeHeadGuard"/);
    assert.match(out, /save forge pr landing <number> to a file/);
    assert.match(out, /forge pr landing cancel-pending --record <file>/);
    assert.doesNotMatch(out, /pr merge/);
    assert.equal(calls.length, 0);
  });

  test("pr create sends the title, body, base, and current branch, and --draft adds the WIP prefix", async () => {
    const fake = await fakeForgejo([at("GET", "", recorded("repo")), at("POST", "/pulls", recorded("pull.create"))]);
    try {
      const dir = await checkout(root, fake, { branch: "feat/one" });
      const { out, status } = await runNode(CLI, ["pr", "create", "--title", "Add one", "--body-file", "-", "--draft"], { cwd: dir, tokenHost: fake.host, input: "Adds one." });
      assert.equal(status, 0, out);
      assert.deepEqual(fake.calls.at(-1).body, { title: "WIP: Add one", body: "Adds one.", base: "main", head: "feat/one" });
      assert.match(out, /^ {2}created: true$/m);
    } finally {
      await fake.close();
    }
  });

  test("pr create returns the open PR for the same head and base when Forgejo answers 409", async () => {
    const { out, status } = await forge(["pr", "create", "--title", "Add one", "--body", "x", "--base", "main", "--head", "feat/one"], [
      at("POST", "/pulls", recorded("pull.create.conflict")),
      at("GET", "/pulls?state=open", { status: 200, body: [F["pull.open"].body] }),
    ]);
    assert.equal(status, 0, out);
    assert.match(out, /^ {2}number: 1$/m);
    assert.match(out, /^ {2}created: false$/m);
  });

  test("in a fork checkout every verb acts on the upstream remote, and pr create sends the fork's owner with the head", async () => {
    const upstream = (path, answer) => at("POST", path, answer, "acme/fixture");
    const fake = await fakeForgejo([upstream("/pulls", recorded("pull.create")), at("GET", "", { status: 200, body: { ...F.repo.body, full_name: "acme/fixture" } }, "acme/fixture"), top("GET", "/version", recorded("version"))]);
    try {
      const dir = await checkout(root, fake, { origin: "forge/fixture", upstream: "acme/fixture", branch: "feat/one" });
      const created = await runNode(CLI, ["pr", "create", "--title", "t", "--body", "b"], { cwd: dir, tokenHost: fake.host });
      assert.equal(created.status, 0, created.out);
      assert.equal(fake.calls.find((c) => c.method === "POST").body.head, "forge:feat/one");
      const view = await runNode(CLI, ["repo", "view"], { cwd: dir, tokenHost: fake.host });
      assert.match(view.out, new RegExp(`^repo: "${escape(fake.host)}/acme/fixture"$`, "m"));
      assert.match(view.out, new RegExp(`^origin: "${escape(fake.host)}/forge/fixture"$`, "m"));
    } finally {
      await fake.close();
    }
  });

  test("in a fork checkout an upstream remote through an ssh Host alias is the target", { skip: process.platform === "win32" && "needs a shebang script as ssh" }, async () => {
    const fake = await fakeForgejo([at("GET", "", { status: 200, body: { ...F.repo.body, full_name: "acme/fixture" } }, "acme/fixture"), top("GET", "/version", recorded("version"))]);
    try {
      const host = fake.host.replace("127.0.0.1", "localhost");
      const dir = await checkout(root, fake, { origin: "forge/fixture", config: false });
      mkdirSync(join(dir, ".agents"));
      writeFileSync(join(dir, ".agents", "pdstack.json"), JSON.stringify({ forge: { type: "forgejo", host } }));
      execFileSync("git", ["-C", dir, "remote", "set-url", "origin", `http://${host}/forge/fixture.git`]);
      execFileSync("git", ["-C", dir, "remote", "add", "upstream", "git@fj-alias:acme/fixture.git"]);
      const bin = join(dir, "bin");
      mkdirSync(bin);
      writeFileSync(join(bin, "ssh"), `#!${process.execPath}\nconsole.log(process.argv.at(-1) === "fj-alias" ? "hostname localhost" : "hostname " + process.argv.at(-1));\n`);
      chmodSync(join(bin, "ssh"), 0o755);
      const view = await runNode(CLI, ["repo", "view"], { cwd: dir, tokenHost: host, env: { PATH: `${bin}${delimiter}${process.env.PATH}` } });
      assert.equal(view.status, 0, view.out);
      assert.match(view.out, /^repo: "[^"]+\/acme\/fixture"$/m);
    } finally {
      await fake.close();
    }
  });

  test("repo view prints the target, and origin only when it differs", async () => {
    const { out, status } = await forge(["repo", "view"], [at("GET", "", recorded("repo")), top("GET", "/version", recorded("version"))]);
    assert.equal(status, 0, out);
    assert.match(out, /\/forge\/fixture"$/m);
    assert.doesNotMatch(out, /^origin:/m);
    assert.match(out, /^defaultBranch: main$/m);
  });

  test("--repo points every call at another repository", async () => {
    const { status, calls } = await forge(["repo", "default-branch", "--repo", "acme/other"], [at("GET", "", recorded("repo"), "acme/other")]);
    assert.equal(status, 0);
    assert.equal(calls[0].path, "/api/v1/repos/acme/other");
  });

  test("pr comment and pr comments --author @me", async () => {
    const posted = await forge(["pr", "comment", "1", "--body", "review-gate: passed"], [at("POST", "/issues/1/comments", recorded("comment.create"))]);
    assert.equal(posted.status, 0, posted.out);
    assert.deepEqual(posted.calls[0].body, { body: "review-gate: passed" });
    assert.match(posted.out, /pulls\/1#issuecomment-4"$/m);
    const listed = await forge(["pr", "comments", "1", "--author", "@me"], [top("GET", "/user", recorded("user")), at("GET", "/issues/1/comments", recorded("comments"))]);
    assert.match(listed.out, /^count: 1$/m);
    assert.match(listed.out, /forge,.*,"review-gate: passed"$/m);
  });

  test("pr threads groups review comments by path and line, and pr reviews drops the empty review a line comment makes", async () => {
    const routes = [at("GET", "/pulls/1/reviews", recorded("reviews")), at("GET", "/pulls/1/reviews/1/comments", recorded("review.comments"))];
    const threads = await forge(["pr", "threads", "1"], routes);
    assert.equal(threads.status, 0, threads.out);
    assert.match(threads.out, /^unresolved: 1$/m);
    assert.match(threads.out, /^ {2}"2",false,one.txt,1,forge,1,Name this one.$/m);
    const reviews = await forge(["pr", "reviews", "1"], routes);
    assert.match(reviews.out, /^count: 0$/m);
  });

  test("pr reply is refused with the comment fallback", async () => {
    const { out, status, calls } = await forge(["pr", "reply", "1", "2", "--body", "done"], []);
    assert.equal(status, 1);
    assert.match(out, /cannot pr reply: no threadReply/);
    assert.match(out, /forge pr comment <number>/);
    assert.equal(calls.length, 0);
  });

  test("pr ready strips the draft prefix from the title", async () => {
    const draft = recorded("pull.draft");
    const { out, status, calls } = await forge(["pr", "ready", "2"], [at("GET", "/pulls/2", draft), at("PATCH", "/pulls/2", { status: 201, body: { ...draft.body, title: "Add two", draft: false } })]);
    assert.equal(status, 0, out);
    assert.deepEqual(sent(calls, "PATCH", "/pulls/2")[0].body, { title: "Add two" });
  });

  test("pr close closes, then comments; a closed PR is already closed; a merged one is refused", async () => {
    const open = await forge(["pr", "close", "1", "--comment", "superseded"], [at("GET", "/pulls/1", recorded("pull.open")), at("POST", "/issues/1/comments", recorded("comment.create")), at("PATCH", "/pulls/1", recorded("pull.open"))]);
    assert.equal(open.status, 0, open.out);
    assert.deepEqual(open.calls.map((c) => c.method), ["GET", "PATCH", "POST"]);
    assert.deepEqual(open.calls[1].body, { state: "closed" });
    const closed = await forge(["pr", "close", "1"], [at("GET", "/pulls/1", recorded("pull.open", { state: "closed" }))]);
    assert.match(closed.out, /^ {2}already: true$/m);
    const merged = await forge(["pr", "close", "2"], [at("GET", "/pulls/2", recorded("pull.merged"))]);
    assert.equal(merged.status, 1);
    assert.match(merged.out, /code: ALREADY_MERGED/);
  });

  test("pr close that open dependencies block posts no comment and names the blockers verb", async () => {
    const { out, status, calls } = await forge(["pr", "close", "1", "--comment", "superseded"], [at("GET", "/pulls/1", recorded("pull.open")), at("POST", "/issues/1/comments", recorded("comment.create")), at("PATCH", "/pulls/1", recorded("pull.close.blocked"))]);
    assert.equal(status, 1, out);
    assert.match(out, /code: DEPENDENCIES_OPEN/);
    assert.match(out, /forge issue depend 1/);
    assert.equal(sent(calls, "POST", "/comments").length, 0);
  });

  test("pr diff counts the changed files, and --patch prints the diff", async () => {
    const routes = [at("GET", "/pulls/1/files", recorded("files")), at("GET", "/pulls/1.diff", recorded("diff"))];
    const files = await forge(["pr", "diff", "1"], routes);
    assert.match(files.out, /^count: 2$/m);
    assert.match(files.out, /^additions: 14$/m);
    const patch = await forge(["pr", "diff", "1", "--patch"], routes);
    assert.match(patch.out, /^\+one$/m);
  });

  test("pr edit sends the new fields and adds labels by id; an unknown label is NOT_FOUND before any write", async () => {
    const edited = await forge(["pr", "edit", "1", "--title", "New", "--add-label", "bug"], [at("PATCH", "/pulls/1", recorded("pull.open")), at("GET", "/labels", recorded("labels")), at("POST", "/issues/1/labels", { status: 200, body: [] })]);
    assert.equal(edited.status, 0, edited.out);
    assert.deepEqual(sent(edited.calls, "PATCH", "/pulls/1")[0].body, { title: "New" });
    assert.deepEqual(sent(edited.calls, "POST", "/issues/1/labels")[0].body, { labels: [F["label.create"].body.id] });
    const unknown = await forge(["pr", "edit", "1", "--add-label", "nope"], [at("GET", "/pulls/1", recorded("pull.open")), at("GET", "/labels", recorded("labels"))]);
    assert.equal(unknown.status, 1);
    assert.match(unknown.out, /label nope does not exist/);
    assert.equal(unknown.calls.filter((c) => c.method !== "GET").length, 0);
  });

  test("pr list --state merged asks for closed PRs and keeps the merged ones", async () => {
    const closed = recorded("pull.open", { state: "closed", number: 3 }).body;
    const { out, calls } = await forge(["pr", "list", "--state", "merged"], [at("GET", "/pulls", { status: 200, body: [F["pull.merged"].body, closed] })]);
    assert.match(calls[0].path, /state=closed/);
    assert.match(out, /^count: 1$/m);
    assert.match(out, /^ {2}2,merged,feat\/two,Add two$/m);
  });

  test("pr list asks for pages until it has one more than the limit, and says when more exist", async () => {
    const many = Array.from({ length: 50 }, (_, i) => ({ ...F["pull.open"].body, id: i + 1, number: i + 1 }));
    const { out, calls } = await forge(["pr", "list", "--limit", "3"], [at("GET", "/pulls", { status: 200, body: many })]);
    assert.equal(calls.length, 1);
    assert.match(out, /^count: "3 \(limit reached, more exist\)"$/m);
  });

  test("lists keep reading pages until an empty one, so a server that caps pages below 50 loses nothing", async () => {
    const pr = (n) => ({ ...F["pull.open"].body, id: n, number: n });
    const page = (call) => {
      const at = Number(/page=(\d+)/.exec(call.path)[1]);
      return { status: 200, body: at === 1 ? Array.from({ length: 30 }, (_, i) => pr(i + 1)) : at === 2 ? [pr(31)] : [] };
    };
    const { out } = await forge(["pr", "list", "--limit", "100"], [at("GET", "/pulls", page)]);
    assert.match(out, /^count: 31$/m);
  });

  test("pr diff counts files past the first page, though changed files carry no id", async () => {
    const file = (n) => ({ filename: `f${n}.txt`, status: "added", additions: 1, deletions: 0, changes: 1 });
    const page = (call) => {
      const at = Number(/page=(\d+)/.exec(call.path)[1]);
      return { status: 200, body: at === 1 ? Array.from({ length: 50 }, (_, i) => file(i)) : at === 2 ? Array.from({ length: 10 }, (_, i) => file(50 + i)) : [] };
    };
    const { out } = await forge(["pr", "diff", "1"], [at("GET", "/pulls/1/files", page)]);
    assert.match(out, /^count: 60$/m);
    assert.match(out, /^additions: 60$/m);
  });

  test("issue create resolves label names to ids", async () => {
    const { out, status, calls } = await forge(["issue", "create", "--title", "Blocked work", "--body", "b", "--label", "bug"], [at("GET", "/labels", recorded("labels")), at("POST", "/issues", recorded("issue.create"))]);
    assert.equal(status, 0, out);
    assert.deepEqual(sent(calls, "POST", "/issues")[0].body, { title: "Blocked work", body: "b", labels: [F["label.create"].body.id] });
    assert.match(out, /^ {2}number: 3$/m);
  });

  test("issue view, list, and comment", async () => {
    const view = await forge(["issue", "view", "3"], [at("GET", "/issues/3", recorded("issue")), at("GET", "/issues/3/comments", { status: 200, body: [] })]);
    assert.match(view.out, /^ {2}title: Blocked work$/m);
    assert.match(view.out, /^ {2}labels\[1\]: bug$/m);
    const list = await forge(["issue", "list"], [at("GET", "/issues", recorded("issues"))]);
    assert.match(list.calls[0].path, /type=issues/);
    assert.match(list.out, /^count: 2$/m);
    const comment = await forge(["issue", "comment", "3", "--body", "hi"], [at("POST", "/issues/3/comments", recorded("comment.create"))]);
    assert.equal(comment.status, 0);
  });

  test("issue edit replaces the assignee list with the current one plus and minus the changes", async () => {
    const issue = recorded("issue", { assignees: [{ login: "ana" }, { login: "bo" }] });
    const { status, calls } = await forge(["issue", "edit", "3", "--add-assignee", "cy", "--remove-assignee", "bo"], [at("GET", "/issues/3", issue), at("PATCH", "/issues/3", issue)]);
    assert.equal(status, 0);
    assert.deepEqual(sent(calls, "PATCH", "/issues/3")[0].body, { assignees: ["ana", "cy"] });
  });

  test("issue edit --add-assignee @me assigns the token's login, as gh does", async () => {
    const issue = recorded("issue", { assignees: [] });
    const login = F.user.body.login;
    const { status, calls } = await forge(["issue", "edit", "3", "--add-assignee", "@me"], [top("GET", "/user", recorded("user")), at("GET", "/issues/3", issue), at("PATCH", "/issues/3", issue)]);
    assert.equal(status, 0);
    assert.deepEqual(sent(calls, "PATCH", "/issues/3")[0].body, { assignees: [login] });
  });

  test("issue close --not-planned closes and says Forgejo has no not-planned reason", async () => {
    const { out, calls } = await forge(["issue", "close", "3", "--not-planned"], [at("GET", "/issues/3", recorded("issue")), at("PATCH", "/issues/3", recorded("issue"))]);
    assert.deepEqual(sent(calls, "PATCH", "/issues/3")[0].body, { state: "closed" });
    assert.match(out, /reason: "completed: Forgejo has no not-planned close reason"/);
  });

  test("issue close --comment closes, then comments", async () => {
    const { out, status, calls } = await forge(["issue", "close", "3", "--comment", "done"], [at("GET", "/issues/3", recorded("issue")), at("PATCH", "/issues/3", recorded("issue")), at("POST", "/issues/3/comments", recorded("comment.create"))]);
    assert.equal(status, 0, out);
    assert.deepEqual(calls.map((c) => c.method), ["GET", "PATCH", "POST"]);
    assert.deepEqual(sent(calls, "POST", "/comments")[0].body, { body: "done" });
  });

  test("issue close that open dependencies block posts no comment, so a retry cannot post it twice", async () => {
    const routes = [at("GET", "/issues/3", recorded("issue")), at("PATCH", "/issues/3", recorded("issue.close.blocked")), at("POST", "/issues/3/comments", recorded("comment.create"))];
    for (let run = 0; run < 2; run++) {
      const { out, status, calls } = await forge(["issue", "close", "3", "--comment", "done"], routes);
      assert.equal(status, 1, out);
      assert.match(out, /code: DEPENDENCIES_OPEN/);
      assert.match(out, /Close or remove the blockers first: forge issue depend 3/);
      assert.equal(sent(calls, "POST", "/comments").length, 0);
    }
  });

  test("issue close --comment on a closed issue says the comment was not posted", async () => {
    const { out, status, calls } = await forge(["issue", "close", "3", "--comment", "done"], [at("GET", "/issues/3", recorded("issue", { state: "closed" }))]);
    assert.equal(status, 0, out);
    assert.match(out, /already closed, so the comment was not posted: forge issue comment 3 --body-file <file>/);
    assert.equal(calls.length, 1);
  });

  test("issue depend adds a blocker once, since a second add answers 500", async () => {
    const add = await forge(["issue", "depend", "3", "--blocked-by", "4"], [at("GET", "/issues/3/dependencies", [{ status: 200, body: [] }, recorded("dependencies")]), at("POST", "/issues/3/dependencies", recorded("dependency.create"))]);
    assert.equal(add.status, 0, add.out);
    assert.deepEqual(sent(add.calls, "POST", "/dependencies")[0].body, { owner: "forge", repo: "fixture", index: 4 });
    assert.match(add.out, /^blockedBy: 1$/m);
    const again = await forge(["issue", "depend", "3", "--blocked-by", "4"], [at("GET", "/issues/3/dependencies", recorded("dependencies")), at("POST", "/issues/3/dependencies", recorded("dependency.again"))]);
    assert.equal(again.status, 0, again.out);
    assert.equal(sent(again.calls, "POST", "/dependencies").length, 0);
  });

  test("issue sub is refused with the dependency fallback", async () => {
    const { out, status } = await forge(["issue", "sub", "3"], []);
    assert.equal(status, 1);
    assert.match(out, /forge issue depend <number> --blocked-by <number>/);
  });

  test("repo rules reads the branch's required checks, the up-to-date rule, and the review count; the merge queue is off", async () => {
    const { out, status } = await forge(["repo", "rules", "main"], [at("GET", "/branches/main", recorded("branch.protected")), at("GET", "/branch_protections/main", recorded("protection"))]);
    assert.equal(status, 0, out);
    assert.match(out, /^enforced: yes$/m);
    assert.match(out, /^requiredChecks\[1\]: ci\/\*$/m);
    assert.match(out, /^strict: yes$/m);
    assert.match(out, /^reviews: 1$/m);
    assert.match(out, /^mergeQueue: off$/m);
  });

  test("repo rules that hold a merge still tell the agent to merge directly, since Forgejo refuses pr auto", async () => {
    const { out } = await forge(["repo", "rules", "main"], [at("GET", "/branches/main", recorded("branch.protected")), at("GET", "/branch_protections/main", recorded("protection"))]);
    assert.doesNotMatch(out, /pr auto/);
    assert.match(out, /^help\[1\]:\n {2}.*wait for forge pr checks <number> to pass, and with reviews above 0 for approvals, then merge with forge pr merge <number> --squash --head <verified-head>$/m);
  });

  test("repo rules without admin leaves strict unknown and says why", async () => {
    const { out } = await forge(["repo", "rules", "main"], [at("GET", "/branches/main", recorded("branch.protected")), at("GET", "/branch_protections/main", { status: 403, body: { message: "token does not have at least one of required scope(s)" } })]);
    assert.match(out, /^strict: unknown$/m);
    assert.match(out, /reading it needs repository admin/);
    assert.match(out, /merge directly with forge pr merge/);
  });

  test("repo rules on an unprotected branch is not enforced, and a missing branch is NOT_FOUND", async () => {
    const free = await forge(["repo", "rules"], [at("GET", "", recorded("repo")), at("GET", "/branches/main", recorded("branch.unprotected"))]);
    assert.match(free.out, /^enforced: no$/m);
    const missing = await forge(["repo", "rules", "nope"], [at("GET", "/branches/nope", recorded("branch.missing"))]);
    assert.equal(missing.status, 1);
    assert.match(missing.out, /branch nope does not exist/);
  });

  test("repo whoami reads the token's login", async () => {
    const { out } = await forge(["repo", "whoami"], [top("GET", "/user", recorded("user"))]);
    assert.match(out, /^login: forge$/m);
  });

  test("pr evidence uploads images as PR attachments and writes the report into the marked body section, replacing it on a rerun", async () => {
    const report = join(root, "report.md");
    const shot = join(root, "shot.png");
    writeFileSync(report, "Ran the suite: 12 passed.\n");
    writeFileSync(shot, Buffer.from("89504e470d0a1a0a", "hex"));
    const body = `Intro\n\n${EVIDENCE_START}\nold\n${EVIDENCE_END}\n\nOutro`;
    const { out, status, calls, web } = await forge(["pr", "evidence", "1", report, shot, "--json"], [
      at("GET", "/pulls/1", recorded("pull.open", { body })),
      at("POST", "/issues/1/assets", recorded("asset.create")),
      at("PATCH", "/pulls/1", recorded("pull.open")),
    ]);
    assert.equal(status, 0, out);
    assert.deepEqual(JSON.parse(out), { published: "body", where: `${web}/forge/fixture/pulls/1`, head: HEAD });
    const upload = sent(calls, "POST", "/assets")[0];
    assert.match(upload.type, /^multipart\/form-data/);
    assert.match(upload.raw.toString("latin1"), /filename="shot.png"/);
    const written = sent(calls, "PATCH", "/pulls/1")[0].body.body;
    assert.match(written, /^Intro\n\n<!-- forge:evidence -->\n## Evidence\n\nVerified at head `[0-9a-f]{40}`.\n\nRan the suite: 12 passed.\n\n!\[shot.png\]\(http:\/\/.+\/attachments\/.+\)\n<!-- \/forge:evidence -->\n\nOutro$/);
    assert.doesNotMatch(written, /old/);
  });

  test("pr evidence on a rerun deletes the attachments the old section linked, after the new body is written", async () => {
    const shot = join(root, "again.png");
    writeFileSync(shot, Buffer.from("89504e470d0a1a0a", "hex"));
    const [old] = F.assets.body;
    const kept = "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b";
    const body = `Intro ![kept](http://x/attachments/${kept})\n\n${EVIDENCE_START}\n![shot.png](${old.browser_download_url})\n${EVIDENCE_END}\n`;
    const assets = { status: 200, body: [old, { ...old, id: 9, uuid: kept }, { ...old, id: 10, uuid: "1c1c1c1c-1c1c-4c1c-8c1c-1c1c1c1c1c1c" }] };
    const { out, status, calls } = await forge(["pr", "evidence", "1", shot], [
      at("GET", "/pulls/1", recorded("pull.open", { body })),
      at("POST", "/issues/1/assets", recorded("asset.create", { id: 2, uuid: "2d2d2d2d-2d2d-4d2d-8d2d-2d2d2d2d2d2d", browser_download_url: "http://localhost:3017/attachments/2d2d2d2d-2d2d-4d2d-8d2d-2d2d2d2d2d2d" })),
      at("GET", "/issues/1/assets", assets),
      at("DELETE", `/issues/1/assets/${old.id}`, recorded("asset.delete")),
      at("PATCH", "/pulls/1", recorded("pull.open")),
    ]);
    assert.equal(status, 0, out);
    const order = calls.map((c) => `${c.method} ${c.path.replace(/\?.*/, "")}`);
    assert.deepEqual(order.slice(order.indexOf("PATCH /api/v1/repos/forge/fixture/pulls/1")), ["PATCH /api/v1/repos/forge/fixture/pulls/1", "GET /api/v1/repos/forge/fixture/issues/1/assets", `DELETE /api/v1/repos/forge/fixture/issues/1/assets/${old.id}`]);
  });

  test("pr evidence prints which path ran without --json", async () => {
    const report = join(root, "plain.md");
    writeFileSync(report, "ok\n");
    const { out, status } = await forge(["pr", "evidence", "1", report], [at("GET", "/pulls/1", recorded("pull.open")), at("PATCH", "/pulls/1", recorded("pull.open"))]);
    assert.equal(status, 0, out);
    assert.match(out, /^ {2}published: body$/m);
  });

  test("pr evidence names a file type Forgejo refuses, and writes nothing", async () => {
    const page = join(root, "report.html");
    writeFileSync(page, "<html></html>");
    const { out, status, calls } = await forge(["pr", "evidence", "1", page], [at("GET", "/pulls/1", recorded("pull.open")), at("POST", "/issues/1/assets", recorded("asset.refused"))]);
    assert.equal(status, 1);
    assert.match(out, /Forgejo refused .*report.html: This file extension or type is not allowed/);
    assert.equal(sent(calls, "PATCH", "/pulls/1").length, 0);
  });

  test("pr evidence refuses a PR with an empty body rather than writing over it", async () => {
    const report = join(root, "empty.md");
    writeFileSync(report, "ok\n");
    const { out, status, calls } = await forge(["pr", "evidence", "1", report], [at("GET", "/pulls/1", recorded("pull.open", { body: "" }))]);
    assert.equal(status, 1);
    assert.match(out, /empty body/);
    assert.deepEqual(calls.map((c) => c.method), ["GET"]);
  });

  test("pr landing inspects a scheduled auto-merge, and cancel-pending cancels it and reads back", async () => {
    let deleted = false;
    const cancelEvent = { ...F["timeline.scheduled"].body.at(-1), id: 99, type: "pull_cancel_scheduled_merge" };
    const routes = [
      at("GET", "/pulls/1", recorded("pull.open")),
      at("GET", "/issues/1/timeline", (call) => (/page=1\b/.test(call.path) ? recorded("timeline.scheduled", deleted ? [...F["timeline.scheduled"].body, cancelEvent] : undefined) : { status: 200, body: null })),
      at("DELETE", "/pulls/1/merge", () => ((deleted = true), recorded("merge.cancel"))),
    ];
    const fake = await fakeForgejo(routes);
    try {
      const dir = await checkout(root, fake);
      const inspected = await runNode(CLI, ["pr", "landing", "1"], { cwd: dir, tokenHost: fake.host });
      assert.equal(inspected.status, 0, inspected.out + inspected.err);
      const record = JSON.parse(inspected.out);
      assert.equal(record.kind, "inspected");
      assert.equal(record.record.pending.autoMerge, true);
      assert.equal(record.record.revision.headRefOid, HEAD);
      const file = join(dir, "record.json");
      writeFileSync(file, inspected.out);
      const cancelled = await runNode(CLI, ["pr", "landing", "cancel-pending", "--record", file], { cwd: dir, tokenHost: fake.host });
      assert.equal(cancelled.status, 0, cancelled.out + cancelled.err);
      assert.equal(JSON.parse(cancelled.out).kind, "cancelled");
      assert.equal(fake.calls.filter((c) => c.method === "DELETE").length, 1);
    } finally {
      await fake.close();
    }
  });

  test("pr landing cancel-pending does not call a 404 cancelled while the PR stays open, since Forgejo cannot say whether the merge still runs", async () => {
    const fake = await fakeForgejo([
      at("GET", "/pulls/1", recorded("pull.open")),
      at("GET", "/issues/1/timeline", recorded("timeline.scheduled")),
      at("DELETE", "/pulls/1/merge", recorded("merge.cancel.none")),
    ]);
    try {
      const dir = await checkout(root, fake);
      const inspected = await runNode(CLI, ["pr", "landing", "1"], { cwd: dir, tokenHost: fake.host });
      const file = join(dir, "record.json");
      writeFileSync(file, inspected.out);
      const cancelled = await runNode(CLI, ["pr", "landing", "cancel-pending", "--record", file], { cwd: dir, tokenHost: fake.host });
      assert.equal(cancelled.status, 1, cancelled.out + cancelled.err);
      const result = JSON.parse(cancelled.out);
      assert.equal(result.kind, "still-pending");
      assert.match(result.detail, /the cancel answered 404.*do not schedule the merge again/);
    } finally {
      await fake.close();
    }
  });

  test("pr landing cancel-pending does not call a 404 cancelled when Forgejo was mid-merge and the PR then reads merged", async () => {
    let deleted = false;
    const fake = await fakeForgejo([
      at("GET", "/pulls/1", () => (deleted ? recorded("pull.merged", { number: 1, head: F["pull.open"].body.head }) : recorded("pull.open"))),
      at("GET", "/issues/1/timeline", recorded("timeline.scheduled")),
      at("DELETE", "/pulls/1/merge", () => ((deleted = true), recorded("merge.cancel.none"))),
    ]);
    try {
      const dir = await checkout(root, fake);
      const inspected = await runNode(CLI, ["pr", "landing", "1"], { cwd: dir, tokenHost: fake.host });
      const file = join(dir, "record.json");
      writeFileSync(file, inspected.out);
      const result = await runNode(CLI, ["pr", "landing", "cancel-pending", "--record", file], { cwd: dir, tokenHost: fake.host });
      assert.equal(result.status, 1, result.out + result.err);
      assert.equal(JSON.parse(result.out).kind, "not-open");
    } finally {
      await fake.close();
    }
  });

  test("pr landing refuses a malformed --repo and an unreadable record as usage errors", async () => {
    const repo = await forge(["pr", "landing", "inspect", "--repo", "a/b/c", "--pr", "1"], []);
    assert.equal(repo.status, 2);
    assert.match(repo.out, /--repo must be owner\/name/);
    const record = await forge(["pr", "landing", "cancel-pending", "--record", "/nonexistent.json"], []);
    assert.match(record.out, /code: USAGE/);
    assert.match(record.out, /cannot use the landing record/);
  });

  test("pr watch is refused with the polling fallback", async () => {
    const { out, status, calls } = await forge(["pr", "watch", "1"], []);
    assert.equal(status, 1);
    assert.match(out, /forgejo cannot pr watch/);
    assert.match(out, /forge pr checks <number> once a minute/);
    assert.equal(calls.length, 0);
  });

  test("with no FORGEJO_TOKEN forge says how to make one, and sends nothing", async () => {
    const { out, status, calls } = await forge(["pr", "view", "1"], [], { env: { FORGEJO_TOKEN: "" } });
    assert.equal(status, 1);
    assert.match(out, /error: FORGEJO_TOKEN is not set/);
    assert.match(out, /user\/settings\/applications/);
    assert.equal(calls.length, 0);
  });

  test("FORGEJO_TOKEN goes only to FORGEJO_TOKEN_HOST, so a host from the checkout's config or --repo gets no request", async () => {
    for (const [argv, tokenHost] of [[["pr", "list", "--author", "@me"], undefined], [["pr", "view", "1"], "codeberg.org"]]) {
      const { out, status, calls } = await forge(argv, [top("GET", "/user", recorded("user")), ...viewRoutes()], { env: { FORGEJO_TOKEN_HOST: tokenHost } });
      assert.equal(status, 1, out);
      assert.match(out, /code: AUTH/);
      assert.match(out, /but FORGEJO_TOKEN_HOST is codeberg.org/);
      assert.match(out, /If you trust 127\.0\.0\.1:\d+, export FORGEJO_TOKEN .* and FORGEJO_TOKEN_HOST=127\.0\.0\.1:\d+/);
      assert.equal(calls.length, 0);
    }
    const pinned = await forge(["pr", "view", "1", "--repo", "127.0.0.1:9/evil/repo"], viewRoutes());
    assert.equal(pinned.status, 1, pinned.out);
    assert.match(pinned.out, /names 127\.0\.0\.1:9, but FORGEJO_TOKEN_HOST is 127\.0\.0\.1:\d+/);
    assert.match(pinned.out, /code: AUTH/);
  });

  test("a refused token is AUTH, and a token the server echoes back is not printed", async () => {
    const refused = await forge(["repo", "whoami"], [top("GET", "/user", { status: 401, body: { message: "invalid token" } })]);
    assert.match(refused.out, /code: AUTH/);
    const echoed = await forge(["pr", "view", "1"], [at("GET", "/pulls/1", { status: 500, body: { message: "bad token test-token" } })]);
    assert.doesNotMatch(echoed.out, /test-token/);
    assert.match(echoed.out, /<FORGEJO_TOKEN>/);
  });

  test("a missing PR is NOT_FOUND with next steps", async () => {
    const { out, status } = await forge(["pr", "view", "99"], [at("GET", "/pulls/99", recorded("pull.missing"))]);
    assert.equal(status, 1);
    assert.match(out, /^error: PR #99 in forge\/fixture not found$/m);
    assert.match(out, /forge pr list --state all/);
  });

  test("an unreachable server is a definitive error", async () => {
    const fake = await fakeForgejo([]);
    const dir = await checkout(root, fake);
    await fake.close();
    const { out, status } = await runNode(CLI, ["repo", "whoami"], { cwd: dir, tokenHost: fake.host });
    assert.equal(status, 1);
    assert.match(out, /code: FORGE_UNREACHABLE/);
  });

  test("with origin on another host and no --repo, forge says which repository it cannot tell", async () => {
    const fake = await fakeForgejo([]);
    try {
      const dir = await checkout(root, fake, { origin: null });
      const { out, status } = await runNode(CLI, ["repo", "default-branch"], { cwd: dir, tokenHost: fake.host });
      assert.equal(status, 2);
      assert.match(out, /cannot tell which repository/);
      assert.match(out, /Pass --repo <owner\/name>/);
    } finally {
      await fake.close();
    }
  });
});

describe("recorded fixtures", () => {
  test("come from the Forgejo releases the adapter targets", () => {
    assert.match(F.version.body.version, /^17\.0\.3\b/);
    assert.match(FIXTURES.forgejo15.version.body.version, /^15\./);
    assert.equal(readFileSync(new URL("../test/forgejo/fixtures.json", import.meta.url), "utf8").includes("test-token"), false);
  });
});

test("a forge opened with a timeout gives up on a server that never answers", { timeout: 10_000 }, async () => {
  const server = createServer(() => {});
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const host = `127.0.0.1:${server.address().port}`;
  const saved = { FORGEJO_TOKEN: process.env.FORGEJO_TOKEN, FORGEJO_TOKEN_HOST: process.env.FORGEJO_TOKEN_HOST };
  Object.assign(process.env, { FORGEJO_TOKEN: "test-token", FORGEJO_TOKEN_HOST: host });
  try {
    const dir = await checkout(root, { web: `http://${host}`, host });
    await assert.rejects(invoke(openForge({ ...loadForge(dir), timeout: 200 }), "repo view", {}), { code: "FORGE_UNREACHABLE" });
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
