import assert from "node:assert/strict";
import { test } from "node:test";
import { createGithubAdapter, landingArgv, watchArgv } from "./adapters/github.mjs";
import { ForgeError, VERBS, exitCodeFor, invoke, methodName, parseCommand, render, rootHelp, summarizeChecks, withRepo } from "./core.mjs";

function usageError(argv) {
  try {
    parseCommand(argv);
  } catch (error) {
    assert.ok(error instanceof ForgeError);
    assert.equal(error.code, "USAGE");
    assert.equal(exitCodeFor(error), 2);
    return error;
  }
  assert.fail(`parseCommand accepted ${argv.join(" ")}`);
}

test("parseCommand rejects an unknown flag, verb, or group with exit 2", () => {
  const flagError = usageError(["pr", "view", "1", "--bogus"]);
  assert.match(flagError.message, /unknown flag --bogus/);
  assert.equal(flagError.hints[0], "Valid flags: --json, --full, --help, --repo");
  assert.match(usageError(["--verbose"]).message, /unknown flag --verbose/);
  assert.match(usageError(["pr", "frobnicate"]).message, /unknown verb/);
  assert.match(usageError(["gist", "list"]).message, /unknown command/);
});

test("parseCommand rejects an extra positional", () => {
  assert.match(usageError(["pr", "checks", "1", "2"]).message, /unexpected argument: 2/);
});

test("parseCommand returns the verb, camelCase args, and output options", () => {
  assert.deepEqual(parseCommand(["issue", "edit", "4", "--add-label", "a", "--add-label", "b", "--json"]), {
    verb: "issue edit",
    args: { number: 4, addLabel: ["a", "b"] },
    output: { json: true, full: false },
    repo: undefined,
  });
});

const SHA = "a".repeat(40);
const merger = { name: "testforge", capabilities: {}, prMerge: (args) => args };

async function invokeError(adapter, verb, args) {
  const error = await invoke(adapter, verb, args).then(() => assert.fail(`invoke accepted ${verb}`), (e) => e);
  assert.ok(error instanceof ForgeError);
  return error;
}

test("pr merge needs exactly one method and the full --head SHA, on the script path too", async () => {
  const merge = (args) => invokeError(merger, "pr merge", { number: 5, ...args });
  assert.match((await merge({ head: SHA })).message, /exactly one of/);
  assert.match((await merge({ squash: true, rebase: true, head: SHA })).message, /exactly one of/);
  assert.match((await merge({ squash: true })).message, /--head is required/);
  assert.match((await merge({ squash: true, head: "abc1234" })).message, /full 40-character/);
  assert.equal((await merge({ squash: true, head: "" })).code, "USAGE");
  assert.deepEqual(await invoke(merger, "pr merge", { number: 5, squash: true, head: SHA }), { number: 5, squash: true, head: SHA });
});

test("a body comes from --body or --body-file, never both, and is required where the verb writes one", async () => {
  const commenter = { name: "testforge", capabilities: {}, prComment: () => assert.fail("must not run"), issueCreate: () => assert.fail("must not run") };
  assert.match((await invokeError(commenter, "pr comment", { number: 1 })).message, /exactly one of --body, --body-file/);
  assert.match((await invokeError(commenter, "issue create", { title: "t" })).message, /exactly one of --body, --body-file/);
  assert.match((await invokeError(commenter, "issue create", { body: "b" })).message, /--title is required/);
  assert.match(usageError(["pr", "comment", "1", "--body", "x", "--body-file", "f"]).message, /not both/);
  assert.equal(parseCommand(["pr", "comment", "1", "--body-file", "-"]).args.bodyFile, "-");
});

test("invoke refuses a missing, non-numeric, or flag-like positional from the CLI or a script", async () => {
  const closer = { name: "testforge", capabilities: {}, issueClose: () => assert.fail("must not run"), prReply: () => assert.fail("must not run") };
  assert.match((await invokeError(closer, "issue close", {})).message, /missing <number>/);
  assert.match((await invokeError(closer, "issue close", parseCommand(["issue", "close", "12a"]).args)).message, /positive integer, got 12a/);
  assert.match((await invokeError(closer, "issue close", { number: "--help" })).message, /positive integer/);
  assert.match((await invokeError(closer, "pr reply", { number: 1, thread: "--x", body: "b" })).message, /does not start with a dash/);
});

test("invoke refuses bodyFile, so a script cannot send an empty body by passing a path", async () => {
  const creator = { name: "testforge", capabilities: {}, issueCreate: () => assert.fail("must not run") };
  assert.match((await invokeError(creator, "issue create", { title: "t", bodyFile: "/etc/hosts" })).message, /takes body, not bodyFile/);
});

test("a blank title or comment is refused before the adapter runs", async () => {
  const editor = { name: "testforge", capabilities: {}, prEdit: () => assert.fail("must not run"), issueClose: () => assert.fail("must not run") };
  assert.match((await invokeError(editor, "pr edit", { number: 1, title: "" })).message, /--title is empty/);
  assert.match((await invokeError(editor, "issue close", { number: 1, comment: "  " })).message, /--comment is empty/);
});

test("a body that starts with a dash gets a hint to use --body=", () => {
  assert.match(usageError(["pr", "comment", "1", "--body", "- fixed"]).hints[0], /--body=<text>/);
  assert.equal(parseCommand(["pr", "comment", "1", "--body=- fixed"]).args.body, "- fixed");
});

test("forge --help lists the groups with examples", () => {
  assert.match(rootHelp(), /examples\[\d\]:\n {2}forge pr view 42/);
});

test("--help on a verb or group returns usage, not a call", () => {
  assert.match(parseCommand(["issue"]).help, /issue create/);
});

test("--help marks required flags as required, and optional ones in brackets", () => {
  for (const verb of ["merge", "auto"]) {
    const help = parseCommand(["pr", verb, "--help"]).help;
    assert.match(help, new RegExp(`forge pr ${verb} <number> \\(--squash \\| --merge \\| --rebase\\) --head <value> \\[--full\\]`));
    assert.doesNotMatch(help, /\[--head/);
  }
  assert.match(parseCommand(["pr", "create", "--help"]).help, /forge pr create --title <value> \(--body <value> \| --body-file <value>\) \[--base <value>\]/);
  assert.match(parseCommand(["pr", "edit", "--help"]).help, /\[--title <value>\] \[--body <value>\] \[--body-file <value>\]/);
});

const adapter = (capabilities, methods) => ({ name: "testforge", capabilities, ...methods });
const none = { threadReply: false, threadResolve: false, autoMergeHeadGuard: false, artifacts: false, subIssues: false, ciLogs: false, repoRules: false };

test("invoke refuses a verb the adapter lacks the capability for, and names the fallback", async () => {
  const forge = adapter({ ...none, threadReply: true }, { prReply: () => assert.fail("must not run") });
  const error = await invoke(forge, "pr reply", { number: 1, thread: "T", body: "done", resolve: true }).catch((e) => e);
  assert.equal(error.code, "UNSUPPORTED");
  assert.equal(exitCodeFor(error), 1);
  assert.match(error.message, /testforge cannot pr reply: no threadResolve/);
  assert.match(error.hints[0], /PR comment/);
});

test("a forge without repoRules refuses repo rules and says to merge directly", async () => {
  const error = await invoke(adapter(none, { repoRules: () => assert.fail("must not run") }), "repo rules", {}).catch((e) => e);
  assert.equal(error.code, "UNSUPPORTED");
  assert.match(error.hints[0], /merge directly with forge pr merge <number> --squash --head <verified-head>/);
});

test("invoke refuses a verb the adapter does not implement, with the interim command", async () => {
  const error = await invoke(adapter(none, {}), "pr evidence", { number: 1, files: ["a.png"] }).catch((e) => e);
  assert.equal(error.code, "UNSUPPORTED");
  assert.match(error.hints.join("\n"), /pr-evidence\.mjs/);
});

test("invoke refuses an empty body before the adapter runs", async () => {
  const forge = adapter(none, { prComment: () => assert.fail("must not run") });
  const error = await invoke(forge, "pr comment", { number: 1, body: " \n" }).catch((e) => e);
  assert.equal(error.code, "USAGE");
});

test("invoke passes args to the adapter method and returns its data", async () => {
  const forge = adapter(none, { prView: ({ number }) => ({ number }) });
  assert.deepEqual(await invoke(forge, "pr view", { number: 3 }), { number: 3 });
});

test("withRepo pins owner and name, and the host when given, and leaves the origin fields alone", () => {
  const base = { type: "github", host: "github.com", owner: "a", repo: "b" };
  assert.equal(withRepo(base, undefined), base);
  assert.deepEqual(withRepo(base, "c/d"), { ...base, pinned: { owner: "c", repo: "d" } });
  assert.deepEqual(withRepo(base, "GHE.example.com/c/d"), { ...base, pinned: { owner: "c", repo: "d", host: "ghe.example.com" } });
  assert.throws(() => withRepo(base, "c"), ForgeError);
  assert.throws(() => withRepo(base, "c/.."), ForgeError);
  assert.throws(() => withRepo(base, "c/d?x=1"), ForgeError);
});

test("summarizeChecks counts each bucket", () => {
  const checks = ["pass", "pass", "fail", "pending", "skip", "cancel"].map((bucket) => ({ name: bucket, workflow: "", bucket, link: "" }));
  assert.deepEqual(summarizeChecks(checks), { passed: 2, failed: 1, pending: 1, skipped: 1, cancelled: 1, total: 6 });
});

test("the GitHub adapter refuses a merge with no head or method itself, before it runs gh", () => {
  const github = createGithubAdapter({ type: "github", host: "github.com" });
  for (const method of ["prMerge", "prAuto"]) {
    assert.throws(() => github[method]({ number: 5, squash: true }), { code: "USAGE", message: "--head is required" });
    assert.throws(() => github[method]({ number: 5, squash: true, head: "abc" }), { code: "USAGE", message: /full 40-character/ });
    assert.throws(() => github[method]({ number: 5, head: SHA }), { code: "USAGE", message: /exactly one of --squash/ });
  }
});

test("an adapter error with no next step gets one from invoke", async () => {
  const failing = (code) => adapter(none, { prView: () => { throw new ForgeError(code, "boom"); }, repoDefaultBranch: () => { throw new ForgeError(code, "boom"); } });
  assert.deepEqual((await invoke(failing("NOT_FOUND"), "pr view", { number: 9 }).catch((e) => e)).hints, ["forge pr list --state all", "Pass --repo <owner/name> when it lives in another repository"]);
  assert.deepEqual((await invoke(failing("NOT_FOUND"), "repo default-branch", {}).catch((e) => e)).hints, ["Pass --repo <owner/name> when it lives in another repository"]);
  assert.deepEqual((await invoke(failing("FORGE_ERROR"), "pr view", { number: 9 }).catch((e) => e)).hints, ["forge pr view --help"]);
  const kept = adapter(none, { prView: () => { throw new ForgeError("AUTH", "x", ["Run gh auth login"]); } });
  assert.deepEqual((await invoke(kept, "pr view", { number: 9 }).catch((e) => e)).hints, ["Run gh auth login"]);
});

test("a list that hits its limit says more exist and names --limit", () => {
  const prs = [{ number: 1, state: "open", draft: false, head: { ref: "a", sha: "s" }, title: "t" }];
  const capped = render("pr list", { prs, more: true }, {}, { json: false, full: false });
  assert.match(capped, /^count: "1 \(limit reached, more exist\)"/);
  assert.match(capped, /--limit 2/);
  assert.match(render("pr list", { prs, more: false }, {}, { json: false, full: false }), /^count: 1\n/);
  const issues = render("issue list", { issues: [{ number: 1, state: "open", labels: [], title: "t" }], more: true }, {}, { json: false, full: false });
  assert.match(issues, /^count: "1 \(limit reached, more exist\)"[\s\S]*--limit 2/);
});

test("the GitHub adapter has a method for every verb not marked unimplemented", () => {
  const adapter = createGithubAdapter({ type: "github", host: "github.com", owner: "a", repo: "b" });
  const missing = Object.keys(VERBS).filter((verb) => !VERBS[verb].unimplemented && typeof adapter[methodName(verb)] !== "function");
  assert.deepEqual(missing, []);
});

test("--json prints the adapter data unchanged", () => {
  assert.equal(render("repo whoami", "me", {}, { json: true, full: false }), '"me"');
});

test("forge pr watch takes the PR first and --repo as owner/name, and the watcher's own flags as they are", () => {
  const config = { type: "github", host: "github.com", owner: "acme", repo: "widgets" };
  assert.deepEqual(watchArgv(["7", "--repo", "octo/gadgets", "--status-only"], config), ["--pr", "7", "--owner", "octo", "--repo", "gadgets", "--status-only"]);
  assert.deepEqual(watchArgv(["--repo=octo/gadgets"], config), ["--owner", "octo", "--repo", "gadgets"]);
  assert.deepEqual(watchArgv(["--pr", "7", "--owner", "octo", "--repo", "gadgets"], config), ["--pr", "7", "--owner", "octo", "--repo", "gadgets"]);
  assert.deepEqual(watchArgv(["7", "--status-only"], config), ["--pr", "7", "--status-only", "--owner", "acme", "--repo", "widgets"]);
  assert.deepEqual(watchArgv(["7"], { type: "github", host: "github.com" }), ["--pr", "7"]);
  assert.deepEqual(watchArgv(["--stack", "--interval", "30"], config), ["--stack", "--interval", "30"]);
});

test("forge pr landing <number> inspects, and fills --repo from the forge config only when it is absent", () => {
  const config = { type: "github", host: "github.com", owner: "acme", repo: "widgets" };
  assert.deepEqual(landingArgv(["7"], config), ["inspect", "--pr", "7", "--repo", "acme/widgets"]);
  assert.deepEqual(landingArgv(["inspect", "--repo", "o/r", "--pr", "7"], config), ["inspect", "--repo", "o/r", "--pr", "7"]);
  assert.deepEqual(landingArgv(["cancel-pending", "--record", "r.json"], config), ["cancel-pending", "--record", "r.json"]);
  assert.deepEqual(landingArgv(["7"], { type: "github", host: "github.com" }), ["inspect", "--pr", "7"]);
});
