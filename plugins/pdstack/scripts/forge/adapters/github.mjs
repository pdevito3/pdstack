// The stderr patterns and the check buckets follow gh-axi (MIT, (c) 2026 Kun
// Chen, src/errors.ts and src/commands/pr.ts). See NOTICE.md.
import { spawnSync } from "node:child_process";
import { accessSync, constants, readFileSync } from "node:fs";
import { extname, resolve } from "node:path";
import { ForgeError, repoRules, validate } from "../core.mjs";
import { evidenceKind, evidenceReport, evidenceSection, withEvidenceSection } from "../evidence.mjs";

const CAPABILITIES = {
  threadReply: true,
  threadResolve: true,
  autoMergeHeadGuard: true,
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

// What gh says when the host is not a GitHub server it can use.
const NOT_GITHUB = /not a git repository|unable to expand placeholder|point to a known GitHub host|correspond to the GH_HOST|invalid character '<'|HTTP 405\b.*\/api\/graphql/i;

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
const PR_FIELDS = "number,title,state,isDraft,url,author,headRefName,headRefOid,headRepository,headRepositoryOwner,baseRefName,isCrossRepository,mergeable,mergeStateStatus,reviewDecision,statusCheckRollup,labels,body,mergedAt,mergeCommit";
const LIST_FIELDS = "number,title,state,isDraft,author,headRefName,headRefOid";

function pullRequest(pr) {
  return {
    number: pr.number,
    title: pr.title ?? "",
    state: lower(pr.state),
    draft: Boolean(pr.isDraft),
    url: pr.url ?? "",
    author: pr.author?.login ?? "",
    head: {
      ref: pr.headRefName ?? "",
      sha: pr.headRefOid ?? "",
      repo: pr.headRepositoryOwner?.login && pr.headRepository?.name ? `${pr.headRepositoryOwner.login}/${pr.headRepository.name}` : null,
    },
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

export function watchArgv(argv) {
  const out = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const repo = arg === "--repo" ? argv[i + 1] : arg.startsWith("--repo=") ? arg.slice("--repo=".length) : undefined;
    const parts = repo?.split("/");
    if (i === 0 && /^\d+$/.test(arg)) out.push("--pr", arg);
    else if (parts?.length === 3) throw new ForgeError("USAGE", `forge pr watch takes --repo owner/name, got ${repo}`, ["Run forge pr watch from a checkout on that host, with --repo owner/name"]);
    else if (parts?.length === 2) {
      out.push("--owner", parts[0], "--repo", parts[1]);
      if (arg === "--repo") i++;
    } else out.push(arg);
  }
  return out;
}

export function landingArgv(argv, currentRepo) {
  const args = /^\d+$/.test(argv[0] ?? "") ? ["inspect", "--pr", ...argv] : [...argv];
  const named = args.some((a) => a === "--repo" || a.startsWith("--repo="));
  if (args[0] === "inspect" && !named) args.push("--repo", currentRepo());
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

const REPORT = "verification-report";
const ATTACH_SINCE = [2, 99, 0];

function githubEvidenceKind(path) {
  if ([".html", ".htm"].includes(extname(path).toLowerCase())) return "html";
  const kind = evidenceKind(path);
  return kind === "file" ? "other" : kind;
}

function checksAtHead(checks) {
  if (!checks.length) return "No checks have reported at this head yet.";
  return ["Checks at this head:", ...checks.map((c) => `- ${c.bucket}: ${c.workflow ? `${c.workflow} / ` : ""}${c.name}`)].join("\n");
}

const olderThan = (version, min) => {
  const i = version.findIndex((part, j) => part !== min[j]);
  return i >= 0 && version[i] < min[i];
};

const resultRow = (stdout) => {
  const [status, number, , , reason = ""] = (stdout ?? "").split("\n")[0].split("\t");
  return { status, number: Number(number), reason: reason.trim() };
};

/**
 * @param {import("../core.mjs").ForgeConfig} config
 */
export function createGithubAdapter(config) {
  const { pinned } = config;
  const host = pinned?.host ?? config.host;
  const env = { ...process.env, GH_PROMPT_DISABLED: "1", GH_HOST: host };
  if (pinned) env.GH_REPO = `${host}/${pinned.owner}/${pinned.repo}`;

  const guessed = config.guessed && (!pinned?.host || pinned.host === config.host);
  function fail(stderr, number) {
    return guessed ? onGuessedHost(ghError(stderr, number), stderr) : ghError(stderr, number);
  }
  function onGuessedHost(error, said) {
    const forgejo = `If ${host} runs Forgejo, add {"forge":{"type":"forgejo","host":"${host}"}} to .agents/pdstack.json`;
    if (!NOT_GITHUB.test(said)) return new ForgeError(error.code, error.message, error.hints, [forgejo]);
    return new ForgeError("CONFIG", `${host} did not answer as GitHub; forge took it for GitHub Enterprise because no forge key names its forge (gh: ${error.message})`, [
      forgejo,
      `If ${host} runs GitHub Enterprise, run gh auth login --hostname ${host}`,
    ]);
  }

  function passHost() {
    Object.assign(process.env, { GH_PROMPT_DISABLED: env.GH_PROMPT_DISABLED, GH_HOST: env.GH_HOST });
  }
  function spawn(args, input) {
    const result = spawnSync("gh", args, { cwd: config.cwd, env, input, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, timeout: config.timeout });
    if (result.error?.code === "ENOENT") throw new ForgeError("FORGE_CLI_MISSING", "gh is not installed", ["Install the GitHub CLI from https://cli.github.com"]);
    if (result.error?.code === "ETIMEDOUT") throw new ForgeError("FORGE_UNREACHABLE", `gh ${args.slice(0, 2).join(" ")} did not finish in ${config.timeout} ms`);
    if (result.error) throw result.error;
    return result;
  }
  function gh(args, { input, number } = {}) {
    const result = spawn(args, input);
    if (result.status !== 0) throw fail(result.stderr, number);
    return result.stdout;
  }
  function json(args, options) {
    const out = gh(args, options);
    try {
      return JSON.parse(out);
    } catch {
      const error = new ForgeError("FORGE_ERROR", `gh printed something other than JSON: ${out.trim().split("\n")[0].slice(0, 80)}`);
      throw guessed ? onGuessedHost(error, "invalid character '<'") : error;
    }
  }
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
    const error = fail(result.stderr);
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
    if (found.status !== 0) throw fail(found.stderr);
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

  let artifactsBlocker;
  function artifactsUnavailable() {
    if (artifactsBlocker !== undefined) return artifactsBlocker;
    try {
      const version = /gh version (\d+)\.(\d+)\.(\d+)/.exec(spawn(["--version"]).stdout ?? "")?.slice(1).map(Number);
      const extensions = spawn(["extension", "list"]);
      if (!version || olderThan(version, ATTACH_SINCE)) artifactsBlocker = `gh ${version?.join(".") ?? "of an unknown version"} is older than ${ATTACH_SINCE.join(".")}, which added --attach (upgrade gh)`;
      else if (extensions.status !== 0 || !/^gh pr-artifact\s/m.test(extensions.stdout)) artifactsBlocker = "the gh-pr-artifact extension is not installed (gh extension install github/gh-pr-artifact)";
      else artifactsBlocker = null;
    } catch (error) {
      artifactsBlocker = error.message;
    }
    return artifactsBlocker;
  }

  // Images reach both the artifact and the body as references to their
  // absolute path: gh --attach uploads each file and rewrites its reference.
  function editBody(number, body, images) {
    const result = spawn(["pr", "edit", String(number), "--body-file", "-", ...images.flatMap((i) => ["--attach", i.path])], body);
    if (/unknown flag: --attach/.test(result.stderr ?? "")) {
      throw new ForgeError("FORGE_CLI_OLD", `gh is too old to attach images: ${result.stderr.trim()}`, [`Upgrade gh to ${ATTACH_SINCE.join(".")} or later`]);
    }
    if (result.status !== 0) throw ghError(result.stderr, number);
  }

  function publishArtifact(number, args, input) {
    const result = spawn(["pr-artifact", "publish", String(number), ...args], input);
    const row = resultRow(result.stdout);
    const saved = ["created", "updated"].includes(row.status) && row.number > 0;
    if ((saved && result.status !== 0) || /^(could not|failed to) upload/.test(row.reason)) {
      throw new ForgeError("FORGE_ERROR", `gh pr-artifact ${saved ? `saved artifact ${row.number} on #${number} but failed part of it` : "could not publish the report"}: ${row.reason || (result.stderr ?? "").trim() || `exit ${result.status}`}`, [`Fix the file, then run forge pr evidence ${number} again; each run updates the artifacts by name`]);
    }
    return saved ? { number: row.number } : { refused: (result.stderr ?? "").trim().split("\n")[0] || row.reason || `gh pr-artifact exited ${result.status}` };
  }

  function publishArtifacts(number, head, report, images, pages) {
    const published = publishArtifact(number, ["--body-file", "-", "--name", REPORT, "--commit", head, ...images.flatMap((i) => ["--attach", i.path])], report);
    if (published.refused) return { refused: `gh pr-artifact refused the report: ${published.refused}` };
    for (const page of pages) {
      const html = publishArtifact(number, [page.path, "--commit", head]);
      if (html.refused) throw new ForgeError("FORGE_ERROR", `the report is published, but gh pr-artifact refused ${page.path}: ${html.refused}`, [`Run forge pr evidence ${number} again; each run updates the artifacts by name`]);
    }
    return { artifact: pinnedArtifact(number, published.number, head) };
  }

  function pinnedArtifact(number, artifactNumber, head) {
    const listed = json(["pr-artifact", "list", String(number), "--commit", head, "--json", "number,name,commitOid,url"], { number });
    const artifact = listed.find((a) => a.number === artifactNumber);
    if (artifact?.commitOid !== head) {
      throw new ForgeError("FORGE_ERROR", `artifact ${artifactNumber} on #${number} is not pinned to head ${head}`, [`gh pr-artifact list ${number} --commit all`]);
    }
    return artifact;
  }

  return {
    name: "github",
    capabilities: {
      ...CAPABILITIES,
      get artifacts() {
        return artifactsUnavailable() === null;
      },
    },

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
      if (result.status !== 0) throw fail(result.stderr);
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
      if (result.status !== 0) throw fail(result.stderr, number);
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
      if (![0, 1, 8].includes(result.status) || !result.stdout.trim()) throw fail(result.stderr, number);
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

    prEvidence({ number, files }) {
      const inputs = [...new Set(files.map((file) => resolve(file)))].map((path) => {
        const kind = githubEvidenceKind(path);
        if (kind === "other") throw new ForgeError("USAGE", `github takes .md reports, .html pages, and images as evidence, not ${path}`, ["Put CLI output in a .md report as a fenced text block"]);
        try {
          accessSync(path, constants.R_OK);
          return { path, kind, text: kind === "report" ? readFileSync(path, "utf8") : "" };
        } catch (error) {
          throw new ForgeError("USAGE", `cannot read ${path}: ${error.code ?? error.message}`, ["Check the path"]);
        }
      });
      const pr = json(["pr", "view", String(number), "--json", "url,headRefOid,body,statusCheckRollup"], { number });
      if (!pr.body?.trim()) throw new ForgeError("VALIDATION", `#${number} has an empty body, so there is nothing to add the evidence to`, [`Write the PR body first: forge pr edit ${number} --body-file <file>`]);
      const head = pr.headRefOid;
      const withSection = (section) => {
        try {
          return withEvidenceSection(pr.body, section).body;
        } catch (error) {
          throw new ForgeError("VALIDATION", error.message, [`Fix the markers in the body with forge pr edit ${number} --body-file <file>`]);
        }
      };
      withSection("");
      const images = inputs.filter((i) => i.kind === "image").map((i) => ({ path: i.path, url: `<${i.path.replace(/[<>\\]/g, "\\$&")}>` }));
      const pages = inputs.filter((i) => i.kind === "html");
      const reports = [checksAtHead(latestChecks(pr.statusCheckRollup ?? []).map(rollupCheck)), ...inputs.filter((i) => i.kind === "report").map((i) => i.text)];

      const blocker = artifactsUnavailable();
      const { artifact, refused } = blocker ? { refused: blocker } : publishArtifacts(number, head, evidenceReport({ head, reports, uploads: images }), images, pages);
      if (artifact) {
        const core = images.slice(0, 1);
        editBody(number, withSection(evidenceSection({ head, reports: [`The report is the [${REPORT}](${artifact.url}) artifact on the Artifacts tab.`], uploads: core })), core);
        return { published: "artifact", where: artifact.url, head };
      }
      if (pages.length) {
        throw new ForgeError("VALIDATION", `the PR body cannot hold ${pages.map((p) => p.path).join(", ")}, and there is no artifact to publish it to: ${refused}`, ["Fix the artifact path, or put the page's findings in a .md report"]);
      }
      editBody(number, withSection(evidenceSection({ head, reports, uploads: images })), images);
      return { published: "body", where: pr.url, head, reason: refused };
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
      passHost();
      const { main } = await import(new URL("cli.mjs", WATCH_PR));
      return { exitCode: await main(watchArgv(argv)) };
    },

    async prLanding({ argv }) {
      passHost();
      const { main } = await import(new URL("shipping-cli.mjs", WATCH_PR));
      const currentRepo = () => json(["repo", "view", "--json", "nameWithOwner"]).nameWithOwner;
      return { exitCode: await main(landingArgv(argv, currentRepo)) };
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
