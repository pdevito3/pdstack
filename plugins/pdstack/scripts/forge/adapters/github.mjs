// The stderr patterns and the check buckets follow gh-axi (MIT, (c) 2026 Kun
// Chen, src/errors.ts and src/commands/pr.ts). See NOTICE.md.
import { spawnSync } from "node:child_process";
import { ForgeError, repoRules, validate } from "../core.mjs";

const CAPABILITIES = {
  threadReply: true,
  threadResolve: true,
  autoMergeHeadGuard: true,
  artifacts: false,
  subIssues: true,
  ciLogs: true,
  repoRules: true,
};

const STDERR_PATTERNS = [
  [/Could not resolve to a Repository with the name '([^']+)'/, "NOT_FOUND", (m) => `repository ${m[1]} not found`],
  [/Could not resolve to an? .+? with the number of (\d+)/, "NOT_FOUND", (m) => `#${m[1]} does not exist in this repository`],
  [/(?:issue|pull request) (\d+) not found|no pull requests? found/i, "NOT_FOUND", (m, line) => line],
  [/none of the git remotes configured for this repository point to a known GitHub host/i, "USAGE", () => "cannot tell which repository to use from this checkout's git remotes", () => ["Pass --repo <owner/name>"]],
  [/No default remote repository has been set/i, "USAGE", () => "this checkout has several remotes and gh has no default among them", () => ["Run gh repo set-default <owner/name>", "Or pass --repo <owner/name>"]],
  [/no git remotes found/i, "USAGE", () => "this checkout has no git remotes, so there is no repository to act on", () => ["Add the remote with git remote add origin <url>", "Or pass --repo <owner/name>"]],
  [/not a git repository|unable to expand placeholder/i, "USAGE", () => "no repository to act on: this is not a git checkout, or it has no remotes", () => ["Run forge inside the repository's checkout", "Or pass --repo <owner/name>"]],
  [/could not determine current branch|not on any branch/i, "USAGE", () => "HEAD is not on a branch, so gh cannot tell which branch you mean", () => ["Check out a branch, or pass the branch or PR number explicitly"]],
  [/Could not resolve to a node with the global id of '([^']+)'/, "NOT_FOUND", (m) => `review thread ${m[1]} does not exist`, (m, n) => [`forge pr threads ${n}`, "Pass a thread id from its id column"]],
  [/can't be closed because it was already merged/i, "ALREADY_MERGED", () => "the PR is already merged, so it cannot be closed", (m, n) => [`forge pr view ${n}`]],
  [/Head branch was modified/i, "HEAD_MOVED", () => "the PR head is no longer the SHA you passed with --head, so the forge refused the merge", (m, n) => [`forge pr view ${n}`, "Verify the new head, then merge with --head <new-sha>"]],
  [/gh auth login|HTTP 401/, "AUTH", () => "gh is not signed in", () => ["Run gh auth login"]],
  [/missing required scopes? \[?([^\]\n]+)/i, "FORBIDDEN", (m) => `the gh token lacks scope ${m[1]}`, (m) => [`Run gh auth refresh -s ${m[1]}`]],
  [/rate limit/i, "RATE_LIMITED", () => "GitHub rate limit hit", () => ["Wait a minute, then retry"]],
  [/HTTP 403/, "FORBIDDEN", (m, line) => line],
  [/HTTP 404|not found/i, "NOT_FOUND", (m, line) => line],
  [/HTTP 422/, "VALIDATION", (m, line) => line],
];

function ghError(stderr, number) {
  const line = stderr.trim().split("\n").find(Boolean) ?? "gh failed with no message";
  for (const [pattern, code, message, hints] of STDERR_PATTERNS) {
    const match = stderr.match(pattern);
    if (match) return new ForgeError(code, message(match, line), hints?.(match, number ?? "<number>") ?? []);
  }
  return new ForgeError("FORGE_ERROR", line);
}

function bucket(check) {
  const conclusion = (check.conclusion ?? "").toUpperCase();
  if (conclusion === "SUCCESS" || conclusion === "NEUTRAL") return "pass";
  if (["FAILURE", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE"].includes(conclusion)) return "fail";
  if (conclusion === "SKIPPED") return "skip";
  if (conclusion === "CANCELLED") return "cancel";
  if (conclusion) return "pending";
  const state = (check.state ?? "").toUpperCase();
  if (state === "SUCCESS") return "pass";
  if (state === "FAILURE" || state === "ERROR") return "fail";
  if (state === "EXPECTED" || state === "NEUTRAL") return "skip";
  return "pending";
}

// A re-run supersedes the earlier run of the same check, as in gh's own
// `pr checks`, so a passing re-run hides the failure it replaced.
function latestChecks(rollup) {
  const key = (c) => (c.context ? `context:${c.context}` : `check:${c.name}\u0000${c.workflowName ?? ""}`);
  const started = (c) => Date.parse(c.startedAt ?? "") || Infinity;
  const latest = new Map();
  for (const c of rollup) if (!latest.has(key(c)) || started(c) > started(latest.get(key(c)))) latest.set(key(c), c);
  return [...latest.values()];
}

const rollupCheck = (c) => ({
  name: c.name ?? c.context ?? "",
  workflow: c.workflowName ?? "",
  bucket: bucket(c),
  link: c.detailsUrl ?? c.targetUrl ?? "",
});

const lower = (value) => (value ? String(value).toLowerCase() : "");
const PR_FIELDS = "number,title,state,isDraft,url,author,headRefName,headRefOid,baseRefName,isCrossRepository,mergeable,mergeStateStatus,reviewDecision,statusCheckRollup,labels,body,mergedAt,mergeCommit";
const LIST_FIELDS = "number,title,state,isDraft,author,headRefName,headRefOid";

function pullRequest(pr) {
  return {
    number: pr.number,
    title: pr.title ?? "",
    state: lower(pr.state),
    draft: Boolean(pr.isDraft),
    url: pr.url ?? "",
    author: pr.author?.login ?? "",
    head: { ref: pr.headRefName ?? "", sha: pr.headRefOid ?? "" },
    base: { ref: pr.baseRefName ?? "" },
    crossRepository: Boolean(pr.isCrossRepository),
    mergeable: { MERGEABLE: "yes", CONFLICTING: "no" }[pr.mergeable] ?? "unknown",
    mergeState: lower(pr.mergeStateStatus),
    review: lower(pr.reviewDecision) || "none",
    checks: latestChecks(pr.statusCheckRollup ?? []).map(rollupCheck),
    labels: (pr.labels ?? []).map((l) => l.name),
    body: pr.body ?? "",
    mergedAt: pr.mergedAt ?? null,
    mergeCommit: pr.mergeCommit?.oid ?? null,
    authorRole: null,
  };
}

// The job log API serves a finished job while the rest of its run still
// runs, which `gh run view --log-failed` refuses. The tail ends at the last
// error annotation, where the failure is.
function logTail(log) {
  const lines = log.trimEnd().split("\n").map((line) => line.replace(/^\S+Z /, ""));
  const end = lines.findLastIndex((line) => line.startsWith("##[error]")) + 1 || lines.length;
  return lines.slice(Math.max(0, end - 60), end).join("\n");
}

const numberFromUrl = (url) => Number(/\/(?:pull|issues)\/(\d+)/.exec(url)?.[1]);
const lastLine = (text) => text.trim().split("\n").at(-1) ?? "";
const comment = (c) => ({ id: c.id, author: c.user?.login ?? "", created: c.created_at ?? "", body: c.body ?? "" });
const issueRef = (i) => ({ number: i.number, state: lower(i.state), title: i.title ?? "" });
const logins = (users) => (users ?? []).map((u) => u.login);

// gh fills {owner} and {repo} from GH_REPO, else gh repo set-default, else the
// checkout's remotes, so a fork checkout reaches the same repository as gh pr view.
const repoPath = "repos/{owner}/{repo}";
const repoFields = ["-F", "owner={owner}", "-F", "name={repo}"];

const WATCH_PR = new URL("../../../skills/pdmode/scripts/watch-pr/", import.meta.url);

// The watcher takes --pr, and --repo as a bare name beside --owner. Every forge verb takes the PR
// first and --repo as owner/name, so forge pr watch accepts both forms. With a PR named and no
// repository, the repository comes from the forge config. Without a PR the watcher finds the
// checkout's PR itself.
export function watchArgv(argv, config) {
  const out = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const repo = arg === "--repo" ? argv[i + 1] : arg.startsWith("--repo=") ? arg.slice("--repo=".length) : undefined;
    const parts = repo?.split("/");
    if (i === 0 && /^\d+$/.test(arg)) out.push("--pr", arg);
    else if (parts?.length === 2) {
      out.push("--owner", parts[0], "--repo", parts[1]);
      if (arg === "--repo") i++;
    } else out.push(arg);
  }
  const named = (flag) => out.some((a) => a === flag || a.startsWith(`${flag}=`));
  if (named("--pr") && !named("--owner") && !named("--repo") && config.owner) out.push("--owner", config.owner, "--repo", config.repo);
  return out;
}

// forge pr landing <number> inspects, and inspect reads the repository from the forge config when
// --repo is absent. cancel-pending reads it from the record.
export function landingArgv(argv, config) {
  const args = /^\d+$/.test(argv[0] ?? "") ? ["inspect", "--pr", ...argv] : [...argv];
  const named = args.some((a) => a === "--repo" || a.startsWith("--repo="));
  if (args[0] === "inspect" && !named && config.owner) args.push("--repo", `${config.owner}/${config.repo}`);
  return args;
}

const THREADS_QUERY = `query($owner: String!, $name: String!, $number: Int!, $endCursor: String) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) {
    reviewThreads(first: 100, after: $endCursor) {
      pageInfo { hasNextPage endCursor }
      nodes { id isResolved path line originalLine comments(first: 100) { totalCount nodes { author { login } body createdAt } } }
    } } } }`;
const STATE_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) {
    state headRefOid isInMergeQueue autoMergeRequest { mergeMethod } } } }`;
const REPLY_MUTATION = `mutation($thread: ID!, $body: String!) {
  addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $thread, body: $body }) { comment { url } } }`;
const RESOLVE_MUTATION = `mutation($thread: ID!) { resolveReviewThread(input: { threadId: $thread }) { thread { isResolved } } }`;
const MERGE_QUEUE_QUERY = `query($owner: String!, $name: String!, $branch: String!) {
  repository(owner: $owner, name: $name) { mergeQueue(branch: $branch) { url } } }`;

function legacyStrict(legacyChecks, protection) {
  if (!legacyChecks.length) return false;
  if (protection.refused) return null;
  return Boolean(protection.body.required_status_checks?.strict);
}

const orWithUnknown = (values) => (values.includes(true) ? true : values.includes(null) ? null : false);

function ruleFacts(branch, { legacy, protection, rulesets, mergeQueue }) {
  const rules = (rulesets.body ?? []).flat();
  const params = (type) => rules.filter((r) => r.type === type).map((r) => r.parameters);
  const statusRules = params("required_status_checks");
  const legacyChecks = legacy.required_status_checks?.enforcement_level === "off" ? [] : (legacy.required_status_checks?.contexts ?? []);
  const rulesetStrict = rulesets.refused ? null : statusRules.some((p) => p.strict_required_status_checks_policy);
  const reviews = [
    protection.refused ? null : (protection.body.required_pull_request_reviews?.required_approving_review_count ?? 0),
    rulesets.refused ? null : Math.max(0, ...params("pull_request").map((p) => p.required_approving_review_count)),
  ];
  return {
    branch,
    requiredChecks: [...new Set([...legacyChecks, ...statusRules.flatMap((p) => p.required_status_checks.map((c) => c.context))])],
    checksComplete: !rulesets.refused,
    strict: orWithUnknown([legacyStrict(legacyChecks, protection), rulesetStrict]),
    reviews: reviews.includes(null) ? null : Math.max(...reviews),
    mergeQueue,
    unread: [
      ...(protection.refused ? [`branch protection is on but could not be read, so its up-to-date rule and review count are unknown: ${protection.refused}`] : []),
      ...(rulesets.refused ? [`rulesets: ${rulesets.refused}`] : []),
    ],
  };
}

/**
 * @param {import("../core.mjs").ForgeConfig} config
 */
export function createGithubAdapter(config) {
  const { pinned } = config;
  const host = pinned?.host ?? config.host;
  const env = { ...process.env, GH_PROMPT_DISABLED: "1", GH_HOST: host };
  if (pinned) env.GH_REPO = `${host}/${pinned.owner}/${pinned.repo}`;

  function spawn(args, input) {
    const result = spawnSync("gh", args, { env, input, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
    if (result.error?.code === "ENOENT") throw new ForgeError("FORGE_CLI_MISSING", "gh is not installed", ["Install the GitHub CLI from https://cli.github.com"]);
    if (result.error) throw result.error;
    return result;
  }
  function gh(args, { input, number } = {}) {
    const result = spawn(args, input);
    if (result.status !== 0) throw ghError(result.stderr, number);
    return result.stdout;
  }
  const json = (args, options) => JSON.parse(gh(args, options));
  const pages = (path, number) => json(["api", "--paginate", "--slurp", `${repoPath}/${path}`], { number }).flat();
  const graphql = (query, fields, options) =>
    json(["api", "graphql", ...(options.paginate ? ["--paginate", "--slurp"] : []), "-f", `query=${query}`, ...fields], options);
  const bodyArgs = (body) => (body === undefined ? [] : ["--body-file", "-"]);
  const issueId = (number) => json(["api", `${repoPath}/issues/${number}`], { number }).id;

  function prState(number) {
    const pr = graphql(STATE_QUERY, [...repoFields, "-F", `number=${number}`], { number }).data.repository.pullRequest;
    if (pr.state === "MERGED") return { status: "merged", head: pr.headRefOid };
    if (pr.isInMergeQueue) return { status: "queued", head: pr.headRefOid };
    if (pr.autoMergeRequest) return { status: "auto", head: pr.headRefOid, method: pr.autoMergeRequest.mergeMethod?.toLowerCase() };
    return { status: lower(pr.state), head: pr.headRefOid };
  }

  const whoami = () => json(["api", "user"]).login;
  const defaultBranch = () => json(["api", repoPath]).default_branch;

  // A plan without the feature answers 403, and branch protection answers 404
  // to anyone without admin, so those are a refusal to read, not a failure.
  function readOrRefusal(args) {
    const result = spawn(args);
    if (result.status === 0) return { body: JSON.parse(result.stdout) };
    const error = ghError(result.stderr);
    if (!["FORBIDDEN", "NOT_FOUND"].includes(error.code)) throw error;
    return /Branch not protected/i.test(error.message) ? { body: {} } : { refused: error.message.replace(/^gh: /, "") };
  }

  // The branch endpoint shows legacy required checks to anyone who can read
  // the repository; strict and the review count need the admin-only
  // protection endpoint.
  function readRules(branch) {
    const at = `${repoPath}/branches/${encodeURIComponent(branch)}`;
    const found = spawn(["api", at]);
    if (found.status !== 0 && /Branch not found/i.test(found.stderr)) {
      throw new ForgeError("NOT_FOUND", `branch ${branch} does not exist`, ["forge repo default-branch", "Pass --repo <owner/name> when it lives in another repository"]);
    }
    if (found.status !== 0) throw ghError(found.stderr);
    const legacy = JSON.parse(found.stdout).protection ?? {};
    return {
      legacy,
      protection: legacy.enabled ? readOrRefusal(["api", `${at}/protection`]) : { body: {} },
      rulesets: readOrRefusal(["api", "--paginate", "--slurp", `${repoPath}/rules/branches/${encodeURIComponent(branch)}?per_page=100`]),
      mergeQueue: graphql(MERGE_QUEUE_QUERY, [...repoFields, "-f", `branch=${branch}`], {}).data.repository.mergeQueue !== null,
    };
  }

  const issueComments = (number) => pages(`issues/${number}/comments?per_page=100`, number).map(comment);

  function guardedMerge(number, args, auto) {
    validate(auto ? "pr auto" : "pr merge", { number, ...args });
    const method = ["squash", "merge", "rebase"].find((m) => args[m]);
    const before = prState(number);
    if (["merged", "queued", ...(auto ? ["auto"] : [])].includes(before.status)) {
      if (before.head.toLowerCase() !== args.head.toLowerCase()) {
        throw new ForgeError("HEAD_MOVED", `#${number} is already ${before.status} at head ${before.head}, not ${args.head}`, [`forge pr view ${number}`]);
      }
      return { number, status: before.status, method: before.method ?? method, head: before.head, already: true };
    }
    gh(["pr", "merge", String(number), `--${method}`, "--match-head-commit", args.head, ...(auto ? ["--auto"] : [])], { number });
    const after = prState(number);
    return { number, status: after.status, method, head: after.head, already: false };
  }

  return {
    name: "github",
    capabilities: CAPABILITIES,

    prView({ number }) {
      const pr = pullRequest(json(["pr", "view", ...(number ? [String(number)] : []), "--json", PR_FIELDS], { number }));
      const role = gh(["api", `${repoPath}/pulls/${pr.number}`, "--jq", ".author_association"], { number: pr.number }).trim();
      return { ...pr, authorRole: lower(role) || null };
    },

    prList({ state = "open", author, head, limit = 30 }) {
      const max = Number(limit);
      const args = ["pr", "list", "--state", state, "--limit", String(max + 1), "--json", LIST_FIELDS];
      if (author) args.push("--author", author);
      if (head) args.push("--head", head);
      const prs = json(args).map((pr) => {
        const { number, title, state: s, draft, author: a, head: h } = pullRequest(pr);
        return { number, title, state: s, draft, author: a, head: h };
      });
      return { prs: prs.slice(0, max), more: prs.length > max };
    },

    prCreate({ title, body, base, head, draft }) {
      const args = ["pr", "create", "--title", title, ...bodyArgs(body)];
      if (base) args.push("--base", base);
      if (head) args.push("--head", head);
      if (draft) args.push("--draft");
      const result = spawn(args, body);
      const existing = /already exists:?\s*(https:\/\/\S+\/pull\/\d+)/.exec(result.stderr ?? "");
      if (result.status !== 0 && existing) return { number: numberFromUrl(existing[1]), url: existing[1], created: false };
      if (result.status !== 0) throw ghError(result.stderr);
      const url = lastLine(result.stdout);
      return { number: numberFromUrl(url), url, created: true };
    },

    prEdit({ number, title, body, base, addLabel = [], removeLabel = [] }) {
      const args = ["pr", "edit", String(number), ...bodyArgs(body)];
      if (title) args.push("--title", title);
      if (base) args.push("--base", base);
      for (const label of addLabel) args.push("--add-label", label);
      for (const label of removeLabel) args.push("--remove-label", label);
      return { number, url: lastLine(gh(args, { input: body, number })) };
    },

    prReady({ number }) {
      gh(["pr", "ready", String(number)], { number });
      return { number, ready: true };
    },

    prClose({ number, comment: closing }) {
      const result = spawn(["pr", "close", String(number), ...(closing ? ["--comment", closing] : [])]);
      if (result.status !== 0) throw ghError(result.stderr, number);
      return { number, state: "closed", already: /is already closed/i.test(result.stderr ?? "") };
    },

    prComment({ number, body }) {
      return { number, url: lastLine(gh(["pr", "comment", String(number), "--body-file", "-"], { input: body, number })) };
    },

    prComments({ number, author }) {
      const login = author === "@me" ? whoami() : author;
      return { comments: issueComments(number).filter((c) => !login || c.author === login) };
    },

    prThreads({ number, unresolved }) {
      const threads = graphql(THREADS_QUERY, [...repoFields, "-F", `number=${number}`], { number, paginate: true })
        .flatMap((page) => page.data.repository.pullRequest.reviewThreads.nodes)
        .map((t) => ({
          id: t.id,
          resolved: t.isResolved,
          path: t.path ?? "",
          line: t.line ?? t.originalLine ?? null,
          author: t.comments.nodes[0]?.author?.login ?? "",
          comments: t.comments.totalCount,
          body: t.comments.nodes[0]?.body ?? "",
          replies: t.comments.nodes.slice(1).map((c) => ({ author: c.author?.login ?? "", created: c.createdAt ?? "", body: c.body ?? "" })),
        }))
        .filter((t) => !unresolved || !t.resolved);
      return { threads };
    },

    prReply({ number, thread, body, resolve }) {
      const reply = graphql(REPLY_MUTATION, ["-f", `thread=${thread}`, "-f", `body=${body}`], { number }).data.addPullRequestReviewThreadReply.comment;
      const resolved = resolve ? graphql(RESOLVE_MUTATION, ["-f", `thread=${thread}`], { number }).data.resolveReviewThread.thread.isResolved : false;
      return { thread, url: reply.url, resolved };
    },

    // GitHub records each thread reply as a COMMENTED review with an empty
    // body; pr threads already shows those comments.
    prReviews({ number }) {
      const reviews = pages(`pulls/${number}/reviews?per_page=100`, number)
        .filter((r) => r.state !== "COMMENTED" || r.body)
        .map((r) => ({
          id: r.id,
          author: r.user?.login ?? "",
          state: lower(r.state),
          commit: r.commit_id ?? "",
          submitted: r.submitted_at ?? "",
          body: r.body ?? "",
        }));
      return { reviews };
    },

    prChecks({ number, logs }) {
      const result = spawn(["pr", "checks", String(number), "--json", "name,state,bucket,workflow,link"]);
      if (/no checks reported/i.test(result.stderr ?? "")) return { checks: [] };
      if (![0, 1, 8].includes(result.status) || !result.stdout.trim()) throw ghError(result.stderr, number);
      const checks = JSON.parse(result.stdout).map((c) => ({ name: c.name, workflow: c.workflow ?? "", bucket: c.bucket === "skipping" ? "skip" : c.bucket, link: c.link ?? "" }));
      if (!logs) return { checks };
      return {
        checks,
        logs: checks
          .filter((c) => c.bucket === "fail")
          .map((c) => {
            const job = /\/actions\/runs\/\d+\/job\/(\d+)/.exec(c.link)?.[1];
            if (!job) return { name: c.name, text: `no log through gh; open ${c.link || "the check on the forge"}` };
            return { name: c.name, text: logTail(gh(["api", `${repoPath}/actions/jobs/${job}/logs`], { number })) };
          }),
      };
    },

    prMerge({ number, ...args }) {
      return guardedMerge(number, args, false);
    },

    prAuto({ number, ...args }) {
      return guardedMerge(number, args, true);
    },

    prCancelAuto({ number }) {
      gh(["pr", "merge", String(number), "--disable-auto"], { number });
      return { number, status: prState(number).status };
    },

    prDiff({ number, patch }) {
      const files = json(["pr", "view", String(number), "--json", "files"], { number }).files.map((f) => ({ path: f.path, additions: f.additions, deletions: f.deletions }));
      return { files, patch: patch ? gh(["pr", "diff", String(number)], { number }) : undefined };
    },

    issueCreate({ title, body, label = [] }) {
      const args = ["issue", "create", "--title", title, "--body-file", "-"];
      for (const l of label) args.push("--label", l);
      const url = lastLine(gh(args, { input: body }));
      return { number: numberFromUrl(url), url };
    },

    issueView({ number }) {
      const i = json(["issue", "view", String(number), "--json", "number,title,state,author,assignees,labels,body,url"], { number });
      return {
        number: i.number,
        title: i.title,
        state: lower(i.state),
        author: i.author?.login ?? "",
        assignees: logins(i.assignees),
        labels: (i.labels ?? []).map((l) => l.name),
        body: i.body ?? "",
        url: i.url,
        comments: issueComments(number),
      };
    },

    issueList({ state = "open", label = [], limit = 30 }) {
      const max = Number(limit);
      const args = ["issue", "list", "--state", state, "--limit", String(max + 1), "--json", "number,title,state,labels"];
      for (const l of label) args.push("--label", l);
      const issues = json(args).map((i) => ({ ...issueRef(i), labels: (i.labels ?? []).map((l) => l.name) }));
      return { issues: issues.slice(0, max), more: issues.length > max };
    },

    issueComment({ number, body }) {
      return { number, url: lastLine(gh(["issue", "comment", String(number), "--body-file", "-"], { input: body, number })) };
    },

    issueEdit({ number, title, body, addLabel = [], removeLabel = [], addAssignee = [], removeAssignee = [] }) {
      const args = ["issue", "edit", String(number), ...bodyArgs(body)];
      if (title) args.push("--title", title);
      for (const l of addLabel) args.push("--add-label", l);
      for (const l of removeLabel) args.push("--remove-label", l);
      for (const a of addAssignee) args.push("--add-assignee", a);
      for (const a of removeAssignee) args.push("--remove-assignee", a);
      return { number, url: lastLine(gh(args, { input: body, number })) };
    },

    issueClose({ number, comment: closing, notPlanned }) {
      const args = ["issue", "close", String(number)];
      if (closing) args.push("--comment", closing);
      if (notPlanned) args.push("--reason", "not planned");
      gh(args, { number });
      return { number, state: "closed" };
    },

    issueDepend({ number, blockedBy }) {
      const path = `issues/${number}/dependencies/blocked_by`;
      const current = () => pages(`${path}?per_page=100`, number).map(issueRef);
      if (blockedBy && !current().some((i) => i.number === Number(blockedBy))) {
        gh(["api", "--method", "POST", `${repoPath}/${path}`, "-F", `issue_id=${issueId(blockedBy)}`], { number });
      }
      return { blockers: current() };
    },

    issueSub({ number, add }) {
      const path = `issues/${number}/sub_issues`;
      const current = () => pages(`${path}?per_page=100`, number).map((i) => ({ ...issueRef(i), assignees: logins(i.assignees) }));
      if (add && !current().some((i) => i.number === Number(add))) {
        gh(["api", "--method", "POST", `${repoPath}/${path}`, "-F", `sub_issue_id=${issueId(add)}`], { number });
      }
      return { subIssues: current() };
    },

    async prWatch({ argv }) {
      const { main } = await import(new URL("cli.mjs", WATCH_PR));
      return { exitCode: await main(watchArgv(argv, config)) };
    },

    async prLanding({ argv }) {
      const { main } = await import(new URL("shipping-cli.mjs", WATCH_PR));
      return { exitCode: await main(landingArgv(argv, config)) };
    },

    // Not gh repo view: with no argument it ignores GH_REPO, so --repo would not show.
    repoView() {
      const view = json(["api", repoPath]);
      return {
        repo: `${new URL(view.html_url).host}/${view.full_name}`,
        origin: config.owner ? `${config.host}/${config.owner}/${config.repo}` : null,
        defaultBranch: view.default_branch,
      };
    },

    repoRules({ branch = defaultBranch() }) {
      return repoRules(ruleFacts(branch, readRules(branch)));
    },

    repoDefaultBranch: defaultBranch,

    repoWhoami: whoami,
  };
}
