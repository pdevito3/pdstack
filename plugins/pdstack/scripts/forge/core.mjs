import { parseArgs } from "node:util";
import { encode, renderLines, renderOutput, truncate } from "./output.mjs";

/**
 * @typedef {"github" | "forgejo"} ForgeType
 * @typedef {{ type: ForgeType, host: string, owner?: string, repo?: string, guessed?: true, pinned?: { owner: string, repo: string, host?: string }, cwd?: string }} ForgeConfig
 *   cwd is the checkout the forge CLI runs in, when it is not the process's directory.
 * @typedef {"threadReply" | "threadResolve" | "autoMergeHeadGuard" | "artifacts" | "subIssues" | "ciLogs" | "repoRules"} Capability
 * @typedef {Record<Capability, boolean>} Capabilities
 * @typedef {"pass" | "fail" | "pending" | "skip" | "cancel"} CheckBucket
 * @typedef {{ name: string, workflow: string, bucket: CheckBucket, link: string }} Check
 * @typedef {{ passed: number, failed: number, pending: number, skipped: number, cancelled: number, total: number }} CheckSummary
 * @typedef {{ number: number, title: string, state: "open" | "closed" | "merged", draft: boolean, url: string,
 *   author: string, head: { ref: string, sha: string }, base: { ref: string }, crossRepository: boolean,
 *   mergeable: "yes" | "no" | "unknown", mergeState: string, review: string, checks: Check[],
 *   labels: string[], body: string, mergedAt: string | null, mergeCommit: string | null, authorRole: string | null }} PullRequest
 * @typedef {{ published: "artifact" | "body", where: string, head: string, reason?: string }} EvidenceResult
 * @typedef {{ branch: string, requiredChecks: string[], checksComplete: boolean, strict: boolean | null, reviews: number | null,
 *   mergeQueue: boolean | null, unread: string[] }} RuleFacts
 * @typedef {{ branch: string, enforced: "yes" | "no" | "unknown", requiredChecks: string[], strict: boolean | null,
 *   reviews: number | null, mergeQueue: boolean | null, unread: string[] }} RepoRules
 * @typedef {{ name: string, capabilities: Capabilities } & Record<string, (args: object) => unknown>} Adapter
 *   One method per verb, named by methodName: "pr view" is prView. A passthrough verb's method takes
 *   { argv }, the verb's own arguments unparsed, writes its own output, and returns { exitCode }.
 */

export class ForgeError extends Error {
  /**
   * @param {string} code @param {string} message
   * @param {string[]} [hints] next steps; with none, invoke fills the verb's defaults
   * @param {string[]} [notes] printed after the hints, and never in place of them
   */
  constructor(code, message, hints = [], notes = []) {
    super(message);
    this.code = code;
    this.hints = hints;
    this.notes = notes;
  }
}

export const exitCodeFor = (error) => (error instanceof ForgeError && error.code === "USAGE" ? 2 : 1);

const BODY_LIMIT = 500;
const ROW_BODY_LIMIT = 120;
const SHA = /^[0-9a-f]{40}$/i;

const num = (name, optional = false) => ({ name, kind: "number", optional });
const str = (name, optional = false) => ({ name, kind: "string", optional });
const files = { name: "files", kind: "string", variadic: true };

const text = { type: "string" };
const flag = { type: "boolean" };
const list = { type: "string", multiple: true };
const body = { body: text, "body-file": text };
const methods = { squash: flag, merge: flag, rebase: flag };
const BODY = Object.keys(body);
const METHOD = Object.keys(methods);

const GLOBAL_OPTIONS = { json: flag, full: flag, help: flag, repo: text };

function formatChecks(s) {
  if (s.total === 0) return "none reported";
  const parts = [`${s.passed} passed`, `${s.failed} failed`];
  if (s.pending) parts.push(`${s.pending} pending`);
  if (s.skipped) parts.push(`${s.skipped} skipped`);
  if (s.cancelled) parts.push(`${s.cancelled} cancelled`);
  return `${parts.join(", ")}, ${s.total} total`;
}

/** @param {Check[]} checks @returns {CheckSummary} */
export function summarizeChecks(checks) {
  const count = (bucket) => checks.filter((c) => c.bucket === bucket).length;
  return {
    passed: count("pass"),
    failed: count("fail"),
    pending: count("pending"),
    skipped: count("skip"),
    cancelled: count("cancel"),
    total: checks.length,
  };
}

const oneLine = (value, full) => (full ? value : truncate(value.replace(/\s+/g, " ").trim(), ROW_BODY_LIMIT));

const fullSha = (args) => (SHA.test(args.head) ? undefined : `--head must be the full 40-character commit SHA, got ${args.head}`);

const moreHint = (shown) => `More exist past ${shown}: repeat the command with a larger --limit, such as --limit ${shown * 2}`;

const listCount = (items, more) => (more ? `${items.length} (limit reached, more exist)` : items.length);

export const VERBS = {
  "pr view": {
    summary: "one PR: state, head, base, checks, review",
    positionals: [num("number", true)],
    render(pr, { full }) {
      const view = {
        number: pr.number,
        title: pr.title,
        state: pr.draft && pr.state === "open" ? "draft" : pr.state,
        author: pr.authorRole ? `${pr.author} (${pr.authorRole})` : pr.author,
        head: `${pr.head.ref} ${pr.head.sha}`,
        base: pr.base.ref,
        checks: formatChecks(summarizeChecks(pr.checks)),
        review: pr.review,
        mergeable: pr.state !== "open" ? undefined : pr.mergeState && pr.mergeState !== "unknown" ? `${pr.mergeable} (${pr.mergeState})` : pr.mergeable,
        mergeCommit: pr.state === "merged" ? pr.mergeCommit : undefined,
        url: pr.url,
      };
      if (full) Object.assign(view, { labels: pr.labels, mergedAt: pr.mergedAt, crossRepository: pr.crossRepository });
      const blocks = [encode({ pr: view })];
      if (full) blocks.push(encode({ body: pr.body || "(empty)" }), encode({ checks: pr.checks }));
      return {
        blocks,
        hints: pr.state === "open"
          ? [`forge pr checks ${pr.number}`, `forge pr merge ${pr.number} --squash --head <verified-head>`]
          : [`forge pr comments ${pr.number}`],
      };
    },
  },
  "pr list": {
    summary: "PRs by state, author, or head branch",
    options: { state: text, author: text, head: text, limit: text },
    check: (args) => {
      if (args.state && !["open", "closed", "merged", "all"].includes(args.state)) return "--state must be open, closed, merged, or all";
      if (args.limit && !/^[1-9]\d*$/.test(args.limit)) return "--limit must be a positive integer";
    },
    render({ prs, more }, { full }) {
      const rows = prs.map((pr) =>
        full
          ? { number: pr.number, state: pr.draft && pr.state === "open" ? "draft" : pr.state, head: pr.head.ref, sha: pr.head.sha, author: pr.author, title: pr.title }
          : { number: pr.number, state: pr.draft && pr.state === "open" ? "draft" : pr.state, head: pr.head.ref, title: pr.title },
      );
      const hints = more ? [moreHint(prs.length), "forge pr view <number>"] : prs.length ? ["forge pr view <number>"] : ["forge pr list --state all"];
      return { blocks: [encode({ count: listCount(prs, more), prs: rows })], hints };
    },
  },
  "pr create": {
    summary: "open a PR, or return the open PR for the same head and base",
    options: { title: text, ...body, base: text, head: text, draft: flag },
    required: [["title"], BODY],
    render: (pr) => ({ blocks: [encode({ pr })], hints: [`forge pr view ${pr.number}`] }),
  },
  "pr edit": {
    summary: "change a PR's title, body, base, or labels",
    positionals: [num("number")],
    options: { title: text, ...body, base: text, "add-label": list, "remove-label": list },
    check: (args) =>
      ["title", "body", "base", "addLabel", "removeLabel"].some((k) => args[k] !== undefined)
        ? undefined
        : "name at least one of --title, --body, --body-file, --base, --add-label, --remove-label",
    render: (pr) => ({ blocks: [encode({ pr })], hints: [`forge pr view ${pr.number}`] }),
  },
  "pr ready": {
    summary: "mark a draft PR ready for review",
    positionals: [num("number")],
    render: (pr) => ({ blocks: [encode({ pr })], hints: [`forge pr view ${pr.number}`] }),
  },
  "pr close": {
    summary: "close a PR without merging it, with an optional closing comment",
    positionals: [num("number")],
    options: { comment: text },
    render: (pr, { comment }) => ({
      blocks: [encode({ pr })],
      hints: pr.already && comment ? [`The PR was already closed, so the comment was not posted: forge pr comment ${pr.number} --body-file <file>`] : [`forge pr view ${pr.number}`],
    }),
  },
  "pr comment": {
    summary: "post a comment on a PR",
    positionals: [num("number")],
    options: { ...body },
    required: [BODY],
    render: (comment, { number }) => ({ blocks: [encode({ comment })], hints: [`forge pr comments ${number}`] }),
  },
  "pr comments": {
    summary: "a PR's conversation comments, oldest first",
    positionals: [num("number")],
    options: { author: text },
    render({ comments }, { number, full }) {
      const rows = comments.map((c) => ({ id: c.id, author: c.author, created: c.created, body: oneLine(c.body, full) }));
      return { blocks: [encode({ count: comments.length, comments: rows })], hints: [`forge pr comment ${number} --body-file <file>`] };
    },
  },
  "pr threads": {
    summary: "a PR's review threads, with path, line, and first comment; --full adds every reply",
    positionals: [num("number")],
    options: { unresolved: flag },
    render({ threads }, { number, full, unresolved }) {
      const rows = threads.map((t) => ({ id: t.id, resolved: t.resolved, path: t.path, line: t.line, author: t.author, comments: t.comments, body: oneLine(t.body, full) }));
      const replies = threads.flatMap((t) => t.replies.map((r) => ({ thread: t.id, author: r.author, created: r.created, body: r.body })));
      const open = threads.filter((t) => !t.resolved).length;
      const blocks = [encode({ count: threads.length, unresolved: open, threads: rows })];
      if (full && replies.length) blocks.push(encode({ replies }));
      const hints = open ? [`forge pr reply ${number} <thread-id> --body-file <file> [--resolve]`] : [];
      if (!full && replies.length) hints.push(`forge pr threads ${number}${unresolved ? " --unresolved" : ""} --full`);
      return { blocks, hints };
    },
  },
  "pr reviews": {
    summary: "a PR's reviews: state, reviewed commit, and summary body, oldest first",
    positionals: [num("number")],
    render({ reviews }, { number, full }) {
      const rows = reviews.map((r) => ({ id: r.id, author: r.author, state: r.state, commit: full ? r.commit : r.commit.slice(0, 7), submitted: r.submitted, body: oneLine(r.body, full) }));
      return { blocks: [encode({ count: reviews.length, reviews: rows })], hints: [`forge pr threads ${number}`] };
    },
  },
  "pr reply": {
    summary: "reply to a review thread, and resolve it with --resolve",
    positionals: [num("number"), str("thread")],
    options: { ...body, resolve: flag },
    needs: (args) => (args.resolve ? ["threadReply", "threadResolve"] : ["threadReply"]),
    required: [BODY],
    render: (reply, { number }) => ({ blocks: [encode({ reply })], hints: [`forge pr threads ${number} --unresolved`] }),
  },
  "pr checks": {
    summary: "CI checks on a PR's head, failing and pending first",
    positionals: [num("number")],
    options: { logs: flag },
    needs: (args) => (args.logs ? ["ciLogs"] : []),
    render(result, { number, full, capabilities }) {
      const order = { fail: 0, pending: 1, cancel: 2, skip: 3, pass: 4 };
      const shown = [...result.checks].sort((a, b) => order[a.bucket] - order[b.bucket]).filter((c) => full || c.bucket !== "pass");
      const blocks = [encode({ number, checks: formatChecks(summarizeChecks(result.checks)) })];
      if (shown.length) blocks.push(encode({ [full ? "all" : "not_passing"]: shown.map(({ name, workflow, bucket, link }) => ({ name, workflow, bucket, link })) }));
      for (const log of result.logs ?? []) blocks.push(`log: ${log.name}\n${log.text}`);
      const failing = result.checks.some((c) => c.bucket === "fail");
      return {
        blocks,
        hints: result.checks.length === 0 ? [`Workflows can still be queued, so run forge pr checks ${number} again in a minute`] : failing && !result.logs ? [capabilities.ciLogs ? `forge pr checks ${number} --logs` : `Open the failing check's link from forge pr checks ${number} --full`] : [],
      };
    },
  },
  "pr merge": {
    summary: "merge a PR now, only if its head is still the SHA you verified",
    positionals: [num("number")],
    options: { ...methods, head: text },
    required: [METHOD, ["head"]],
    check: fullSha,
    render: (merge, { number }) => ({ blocks: [encode({ merge })], hints: merge.status === "merged" ? [] : [`forge pr view ${number}`] }),
  },
  "pr auto": {
    summary: "merge a PR once its checks pass, only if its head is still the SHA you verified",
    positionals: [num("number")],
    options: { ...methods, head: text },
    needs: () => ["autoMergeHeadGuard"],
    required: [METHOD, ["head"]],
    check: fullSha,
    render: (auto, { number }) => ({ blocks: [encode({ auto })], hints: [`forge pr cancel-auto ${number}`] }),
  },
  "pr cancel-auto": {
    summary: "cancel a PR's pending auto-merge",
    positionals: [num("number")],
    needs: () => ["autoMergeHeadGuard"],
    unsupported: [
      "This forge refuses forge pr auto, so the forge CLI armed no auto-merge. To find one set in the web UI, save forge pr landing <number> to a file",
      "Then cancel it with forge pr landing cancel-pending --record <file>",
    ],
    render: (auto, { number }) => ({ blocks: [encode({ auto })], hints: [`forge pr view ${number}`] }),
  },
  "pr diff": {
    summary: "a PR's changed files, and the patch with --patch",
    positionals: [num("number")],
    options: { patch: flag },
    render(diff, { number }) {
      const added = diff.files.reduce((n, f) => n + f.additions, 0);
      const deleted = diff.files.reduce((n, f) => n + f.deletions, 0);
      const blocks = [encode({ count: diff.files.length, additions: added, deletions: deleted, files: diff.files })];
      if (diff.patch !== undefined) blocks.push(diff.patch.trimEnd());
      return { blocks, hints: diff.patch === undefined ? [`forge pr diff ${number} --patch`] : [] };
    },
  },
  "pr evidence": {
    summary: "publish verification evidence for a PR's head: an artifact where the forge has one, else a marked body section",
    positionals: [num("number"), files],
    render: ({ reason, ...evidence }, { number }) => ({
      blocks: [encode({ evidence })],
      hints: [...(evidence.published === "body" ? [`Published to the PR body, not an artifact, because ${reason ?? "this forge has no PR artifacts"}`] : []), `forge pr view ${number}`],
    }),
  },
  "pr watch": {
    summary: "wait until a PR's checks and reviews settle: forge pr watch <number> [watcher flags], see forge pr watch --help",
    passthrough: true,
  },
  "pr landing": {
    summary: "inspect and cancel a PR's pending merge requests before a restack: forge pr landing <number>, or cancel-pending --record <file>",
    passthrough: true,
  },
  "issue create": {
    summary: "open an issue",
    options: { title: text, ...body, label: list },
    required: [["title"], BODY],
    render: (issue) => ({ blocks: [encode({ issue })], hints: [`forge issue view ${issue.number}`] }),
  },
  "issue view": {
    summary: "one issue with its labels and body",
    positionals: [num("number")],
    options: { comments: flag },
    render(issue, { full, comments }) {
      const view = { number: issue.number, title: issue.title, state: issue.state, author: issue.author, assignees: issue.assignees, labels: issue.labels, comments: issue.comments.length, url: issue.url };
      const blocks = [encode({ issue: view }), encode({ body: issue.body ? (full ? issue.body : truncate(issue.body, BODY_LIMIT)) : "(empty)" })];
      if (comments) blocks.push(encode({ comments: issue.comments.map((c) => ({ id: c.id, author: c.author, created: c.created, body: oneLine(c.body, full) })) }));
      return { blocks, hints: comments || issue.comments.length === 0 ? [`forge issue comment ${issue.number} --body-file <file>`] : [`forge issue view ${issue.number} --comments`] };
    },
  },
  "issue list": {
    summary: "issues by state and label",
    options: { state: text, label: list, limit: text },
    check: (args) => {
      if (args.state && !["open", "closed", "all"].includes(args.state)) return "--state must be open, closed, or all";
      if (args.limit && !/^[1-9]\d*$/.test(args.limit)) return "--limit must be a positive integer";
    },
    render: ({ issues, more }) => ({
      blocks: [encode({ count: listCount(issues, more), issues: issues.map((i) => ({ number: i.number, state: i.state, labels: i.labels.join(" "), title: i.title })) })],
      hints: more ? [moreHint(issues.length), "forge issue view <number>"] : issues.length ? ["forge issue view <number>"] : ["forge issue list --state all"],
    }),
  },
  "issue comment": {
    summary: "post a comment on an issue",
    positionals: [num("number")],
    options: { ...body },
    required: [BODY],
    render: (comment, { number }) => ({ blocks: [encode({ comment })], hints: [`forge issue view ${number} --comments`] }),
  },
  "issue edit": {
    summary: "change an issue's title, body, labels, or assignees",
    positionals: [num("number")],
    options: { title: text, ...body, "add-label": list, "remove-label": list, "add-assignee": list, "remove-assignee": list },
    check: (args) =>
      ["title", "body", "addLabel", "removeLabel", "addAssignee", "removeAssignee"].some((k) => args[k] !== undefined)
        ? undefined
        : "name at least one of --title, --body, --body-file, --add-label, --remove-label, --add-assignee, --remove-assignee",
    render: (issue) => ({ blocks: [encode({ issue })], hints: [`forge issue view ${issue.number}`] }),
  },
  "issue close": {
    summary: "close an issue, with an optional closing comment",
    positionals: [num("number")],
    options: { comment: text, "not-planned": flag },
    render: (issue, { comment }) => ({
      blocks: [encode({ issue })],
      hints: issue.already && comment ? [`The issue was already closed, so the comment was not posted: forge issue comment ${issue.number} --body-file <file>`] : [],
    }),
  },
  "issue depend": {
    summary: "list the issues that block an issue, or add one with --blocked-by",
    positionals: [num("number")],
    options: { "blocked-by": text },
    check: (args) => (args.blockedBy && !/^[1-9]\d*$/.test(args.blockedBy) ? "--blocked-by must be an issue number" : undefined),
    render: ({ blockers }, { number }) => ({
      blocks: [encode({ number, blockedBy: blockers.length, blockers })],
      hints: [`forge issue depend ${number} --blocked-by <number>`],
    }),
  },
  "issue sub": {
    summary: "list an issue's sub-issues, or add one with --add",
    positionals: [num("number")],
    options: { add: text },
    needs: () => ["subIssues"],
    check: (args) => (args.add && !/^[1-9]\d*$/.test(args.add) ? "--add must be an issue number" : undefined),
    render: ({ subIssues }, { number }) => ({
      blocks: [encode({ number, count: subIssues.length, subIssues: subIssues.map((i) => ({ number: i.number, state: i.state, assignees: i.assignees.join(" "), title: i.title })) })],
      hints: [`forge issue sub ${number} --add <number>`],
    }),
  },
  "repo view": {
    summary: "the repository every verb acts on, as the forge CLI resolves it, and the origin remote",
    render: (target) => ({ blocks: [encode(textFieldsShowingDifferentOrigin(target))], hints: [pinHint(target)] }),
  },
  "repo rules": {
    summary: "whether a branch's rules require checks before merge (default: the default branch), with the checks, up-to-date rule, review count, and merge queue",
    positionals: [str("branch", true)],
    needs: () => ["repoRules"],
    render(rules, { capabilities }) {
      const known = (value, show) => (value === null ? "unknown" : show(value));
      const view = {
        branch: rules.branch,
        enforced: rules.enforced,
        requiredChecks: rules.requiredChecks,
        strict: known(rules.strict, (v) => (v ? "yes" : "no")),
        reviews: known(rules.reviews, (v) => v),
        mergeQueue: known(rules.mergeQueue, (v) => (v ? "on" : "off")),
        ...(rules.unread.length ? { unread: rules.unread } : {}),
      };
      const shortfall = [
        [rules.enforced === "no", "No rule requires checks before merge"],
        [rules.enforced === "unknown", "The rules could not be read"],
        [rules.strict !== true, `With strict: ${view.strict}, the rules do not wait for an up-to-date branch`],
        [rules.unread.length > 0, "Part of the rules is unread"],
      ].find(([applies]) => applies)?.[1];
      const held = "With enforced: yes, strict: yes and no unread line, the rules hold a merge until the required checks pass on an up-to-date branch";
      const arm = [
        capabilities.autoMergeHeadGuard
          ? `${held}, so forge pr auto <number> --squash --head <verified-head> waits for them, and with reviews above 0 for approvals`
          : `${held}, but this forge's auto-merge does not check the head, so arm none: wait for forge pr checks <number> to pass, and with reviews above 0 for approvals, then merge with forge pr merge <number> --squash --head <verified-head>`,
        ...(rules.mergeQueue ? ["A merge queue is on, so a merge joins the queue: read the PR back with forge pr view <number>"] : []),
      ];
      const direct = `${shortfall}, so arm no auto-merge: wait for forge pr checks <number> to pass, then merge directly with forge pr merge <number> --squash --head <verified-head>`;
      const stop = `${shortfall}, and mergeQueue is ${view.mergeQueue}, so a merge would join the queue without that gate: stop and report the unmet gate. Never change protection settings or use --admin`;
      const hints = shortfall ? [rules.mergeQueue === false ? direct : stop] : arm;
      return { blocks: [encode(view)], hints };
    },
  },
  "repo default-branch": {
    summary: "the repository's default branch",
    render: (branch) => ({ blocks: [encode({ defaultBranch: branch })], hints: [] }),
  },
  "repo whoami": {
    summary: "the login the forge CLI acts as",
    render: (login) => ({ blocks: [encode({ login })], hints: [] }),
  },
};

const sameRepo = (a, b) => a?.toLowerCase() === b?.toLowerCase();

export function textFieldsShowingDifferentOrigin({ repo, origin, defaultBranch }) {
  return { repo, ...(sameRepo(repo, origin) ? {} : { origin: origin ?? "none" }), defaultBranch };
}

/** @param {RuleFacts} facts @returns {RepoRules} */
export function repoRules({ branch, requiredChecks, checksComplete, strict, reviews, mergeQueue, unread }) {
  const enforced = requiredChecks.length ? "yes" : checksComplete ? "no" : "unknown";
  return { branch, enforced, requiredChecks, strict, reviews, mergeQueue, unread };
}

export const pinHint = ({ repo }) => `Every verb acts on ${repo}. Pass --repo <owner/name> to act on another repository`;

const camel = (name) => name.replace(/-(\w)/g, (_, c) => c.toUpperCase());
const kebab = (name) => name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
function positionalProblem(spec, value) {
  if (value === undefined || (spec.variadic && Array.isArray(value) && value.length === 0)) return spec.optional ? undefined : `missing <${spec.name}>`;
  const plain = (v) => typeof v === "string" && v.trim() !== "" && !v.startsWith("-");
  if (spec.variadic) return Array.isArray(value) && value.every(plain) ? undefined : `<${spec.name}> must be file paths`;
  if (spec.kind === "number") return Number.isInteger(value) && value > 0 ? undefined : `<${spec.name}> must be a positive integer, got ${value}`;
  return plain(value) ? undefined : `<${spec.name}> must be a value that does not start with a dash, got ${value}`;
}

export const methodName = (verb) => camel(verb.replace(" ", "-"));

function usage(verb) {
  const entry = VERBS[verb];
  const positionals = (entry.positionals ?? []).map((p) => (p.variadic ? `<${p.name}>...` : p.optional ? `[<${p.name}>]` : `<${p.name}>`));
  const option = (name) => (entry.options[name].type === "boolean" ? `--${name}` : `--${name} <value>`);
  const required = (entry.required ?? []).map((group) => (group.length === 1 ? option(group[0]) : `(${group.map(option).join(" | ")})`));
  const optional = Object.keys(entry.options ?? {}).filter((name) => !entry.required?.flat().includes(name)).map((name) => `[${option(name)}]`);
  return ["forge", verb, ...positionals, ...required, ...optional, "[--full] [--json] [--repo <owner/name>]"].join(" ");
}

function requiredProblem(group, args) {
  const given = group.filter((name) => args[camel(name)] !== undefined && args[camel(name)] !== false).length;
  if (given === 1) return undefined;
  if (group.length === 1) return `--${group[0]} is required`;
  return `give exactly one of ${group.map((name) => `--${name}`).join(", ")}`;
}

function groupHelp(group) {
  const verbs = Object.keys(VERBS).filter((v) => v.startsWith(`${group} `));
  return renderOutput([encode({ usage: `forge ${group} <verb> [args]`, verbs: verbs.map((v) => ({ verb: v, summary: VERBS[v].summary })) })], [`forge ${verbs[0]} --help`]);
}

const ERRORS = "printed on stdout as error, code, and help lines, or as JSON {error, code, help} with --json; exit 2 for a usage error, else 1";
const GROUPS = [...new Set(Object.keys(VERBS).map((v) => v.split(" ")[0]))];
const EXAMPLES = ["forge pr view 42", "forge pr checks 42 --logs", "forge pr merge 42 --squash --head <40-char sha>", "forge issue create --title \"Fix login\" --body-file notes.md"];

export function rootHelp() {
  return renderOutput(
    [encode({ usage: "forge <group> <verb> [args] [--full] [--json] [--repo <owner/name>]", errors: ERRORS, groups: GROUPS.map((g) => ({ group: g, verbs: Object.keys(VERBS).filter((v) => v.startsWith(`${g} `)).length })) }), renderLines("examples", EXAMPLES)],
    GROUPS.map((g) => `forge ${g} --help`),
  );
}

export function parseCommand(argv) {
  const [group, name, ...rest] = argv;
  if (group.startsWith("-")) throw new ForgeError("USAGE", `unknown flag ${group}`, ["Valid flags here: --help", ...GROUPS.map((g) => `Try forge ${g} --help`)]);
  if (!GROUPS.includes(group)) throw new ForgeError("USAGE", `unknown command: ${group}`, GROUPS.map((g) => `forge ${g} --help`));
  if (name === undefined || name === "--help") return { help: groupHelp(group) };
  const verb = `${group} ${name}`;
  const entry = VERBS[verb];
  if (!entry) throw new ForgeError("USAGE", `unknown verb: ${verb}`, [`forge ${group} --help`]);
  if (entry.passthrough) return { verb, args: { argv: rest }, output: { json: false, full: false } };
  let parsed;
  try {
    parsed = parseArgs({ args: rest, options: { ...GLOBAL_OPTIONS, ...entry.options }, allowPositionals: true, strict: true });
  } catch (error) {
    const unknown = /Unknown option '([^']+)'/.exec(error.message)?.[1];
    const hints = /argument is ambiguous/.test(error.message) ? ["Pass a value that starts with a dash as --body=<text>, or use --body-file <file>"] : [];
    const valid = Object.keys({ ...entry.options, ...GLOBAL_OPTIONS }).map((o) => `--${o}`).join(", ");
    if (unknown) hints.push(`Valid flags: ${valid}`);
    throw new ForgeError("USAGE", unknown ? `unknown flag ${unknown}` : error.message.split("\n")[0], [...hints, `forge ${verb} --help`]);
  }
  if (parsed.values.help) return { help: renderOutput([encode({ usage: usage(verb), summary: entry.summary })]) };
  const args = Object.fromEntries(Object.entries(parsed.values).filter(([k]) => !(k in GLOBAL_OPTIONS)).map(([k, v]) => [camel(k), v]));
  const values = [...parsed.positionals];
  for (const spec of entry.positionals ?? []) {
    const value = spec.variadic ? values.splice(0) : values.shift();
    if (value !== undefined) args[spec.name] = spec.kind === "number" && /^[1-9]\d*$/.test(value) ? Number(value) : value;
  }
  if (values.length) throw new ForgeError("USAGE", `unexpected argument: ${values[0]}`, [usage(verb)]);
  if (args.body !== undefined && args.bodyFile !== undefined) throw new ForgeError("USAGE", "give --body or --body-file, not both", [usage(verb)]);
  return { verb, args, output: { json: Boolean(parsed.values.json), full: Boolean(parsed.values.full) }, repo: parsed.values.repo };
}

export function withRepo(config, spec) {
  if (spec === undefined) return config;
  const parts = spec.split("/");
  if (parts.length < 2 || parts.length > 3 || parts.some((p) => !/^[\w.:-]+$/.test(p) || /^\.+$/.test(p))) throw new ForgeError("USAGE", `--repo must be owner/name or host/owner/name, got ${spec}`, ["Pass --repo as owner/name, such as --repo octo/widgets"]);
  const [owner, repo] = parts.slice(-2);
  if (parts.length === 2) return { ...config, pinned: { owner, repo } };
  return { ...config, pinned: { owner, repo, host: parts[0].toLowerCase() } };
}

export function validate(verb, args) {
  const entry = VERBS[verb];
  if (!entry) throw new ForgeError("USAGE", `unknown verb: ${verb}`);
  if (args.body !== undefined && !args.body.trim()) {
    throw new ForgeError("USAGE", "refusing to write an empty body", ["Check that the read that produced the body succeeded, then pass the text again"]);
  }
  if (args.bodyFile !== undefined) throw new ForgeError("USAGE", "invoke takes body, not bodyFile: read the file and pass its text as body");
  for (const spec of entry.positionals ?? []) {
    const problem = positionalProblem(spec, args[spec.name]);
    if (problem) throw new ForgeError("USAGE", problem, [usage(verb)]);
  }
  const blank = Object.keys(args).find((k) => typeof args[k] === "string" && !args[k].trim());
  if (blank) throw new ForgeError("USAGE", `--${kebab(blank)} is empty`, [usage(verb)]);
  const problem = (entry.required ?? []).map((group) => requiredProblem(group, args)).find(Boolean) ?? entry.check?.(args);
  if (problem) throw new ForgeError("USAGE", problem, [usage(verb)]);
}

export async function invoke(adapter, verb, args = {}) {
  validate(verb, args);
  const entry = VERBS[verb];
  const missing = (entry.needs?.(args) ?? []).filter((c) => !adapter.capabilities[c]);
  if (missing.length) {
    throw new ForgeError("UNSUPPORTED", `${adapter.name} cannot ${verb}: no ${missing.join(", ")}`, entry.unsupported ?? missing.map((c) => FALLBACKS[c]));
  }
  const run = adapter[methodName(verb)];
  if (!run) throw new ForgeError("UNSUPPORTED", `${adapter.name} does not implement ${verb}`);
  try {
    return await run.call(adapter, args);
  } catch (error) {
    throw error instanceof ForgeError && error.hints.length === 0 ? new ForgeError(error.code, error.message, nextSteps(error.code, verb), error.notes) : error;
  }
}

function nextSteps(code, verb) {
  const group = verb.split(" ")[0];
  if (code !== "NOT_FOUND") return [`forge ${verb} --help`];
  const elsewhere = "Pass --repo <owner/name> when it lives in another repository";
  return group === "repo" ? [elsewhere] : [`forge ${group} list --state all`, elsewhere];
}

const FALLBACKS = {
  threadReply: "Reply with forge pr comment <number> --body-file <file>, quoting the thread's path and line",
  threadResolve: "Leave the thread open and say in a PR comment that the fix landed",
  autoMergeHeadGuard: "Wait for checks with forge pr checks <number>, then merge with forge pr merge <number> --squash --head <sha>",
  subIssues: "Link the issues with forge issue depend <number> --blocked-by <number>",
  ciLogs: "Open the check's link from forge pr checks <number> --full",
  repoRules: "Treat the rules as not enforced and arm no auto-merge: wait for forge pr checks <number> to pass, then merge directly with forge pr merge <number> --squash --head <verified-head>. If the branch requires a merge queue, stop and report the unmet gate",
};

export function render(verb, data, args, output, capabilities) {
  if (output.json) return JSON.stringify(data, null, 2);
  const { blocks, hints } = VERBS[verb].render(data, { ...args, full: output.full, capabilities });
  return renderOutput(blocks, hints);
}
