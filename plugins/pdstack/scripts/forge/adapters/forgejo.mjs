// The draft-title prefixes, the head-out-of-date match, the retry of a merge
// Forgejo answers with 405 "try again later", and the read-back after a merge
// error follow forgejo-axi (MIT, (c) 2026 Evelyn Scidmore, src/forgejo.ts and
// src/http.ts). See NOTICE.md.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { resolveForge, sshHostsFor } from "../config.mjs";
import { ForgeError, repoRules, validate } from "../core.mjs";
import { evidenceKind, evidenceSection, withEvidenceSection } from "../evidence.mjs";
import { cancelPending, inspectLanding, parseLandingRecord } from "../../../skills/pdmode/scripts/watch-pr/shipping.mjs";

const PAGE = 50;
// Forgejo 16 added the Actions job and job-log routes; 15 LTS has neither.
const LOGS_SINCE = 16;
const MERGE_RETRIES = 30;
const DROPPED_SCHEDULE_WAIT = 5000;

const DRAFT_PREFIX = /^(?:WIP:|\[WIP\])\s*/i;
const HEAD_OUT_OF_DATE = /head (?:is )?out of date|head (?:changed|mismatch)|commit (?:changed|mismatch|out of date)/i;

const BUCKET = { success: "pass", skipped: "skip", pending: "pending", failure: "fail", error: "fail", warning: "fail" };

const TOKEN_HOST = "codeberg.org";

const CI_LOGS_FALLBACK = "Open the check's link from forge pr checks <number> --full";

function webUrl(host) {
  const loopback = /^(?:localhost|127(?:\.\d+){3}|\[::1\])(?::\d+)?$/.test(host);
  return `${loopback ? "http" : "https"}://${host}`;
}

const sameRepo = (a, b) => a.owner.toLowerCase() === b.owner.toLowerCase() && a.repo.toLowerCase() === b.repo.toLowerCase();

function pullRequest(pr, { checks = [], review = "none" } = {}) {
  const state = pr.merged ? "merged" : pr.state;
  return {
    number: pr.number,
    title: pr.title ?? "",
    state,
    draft: Boolean(pr.draft),
    url: pr.html_url ?? "",
    author: pr.user?.login ?? "",
    head: { ref: pr.head?.ref ?? "", sha: pr.head?.sha ?? "", repo: pr.head?.repo?.full_name || null },
    base: { ref: pr.base?.ref ?? "" },
    crossRepository: pr.head?.repo_id !== pr.base?.repo_id,
    mergeable: state !== "open" ? "unknown" : pr.mergeable ? "yes" : "no",
    mergeState: "",
    review,
    checks,
    labels: (pr.labels ?? []).map((l) => l.name),
    body: pr.body ?? "",
    mergedAt: pr.merged_at ?? null,
    mergeCommit: pr.merged ? (pr.merge_commit_sha ?? null) : null,
    authorRole: null,
  };
}

function reviewDecision(reviews) {
  const latest = new Map();
  for (const r of reviews) if (!r.dismissed && ["APPROVED", "REQUEST_CHANGES"].includes(r.state)) latest.set(r.user?.login, r.state);
  const states = [...latest.values()];
  return states.includes("REQUEST_CHANGES") ? "changes_requested" : states.includes("APPROVED") ? "approved" : "none";
}

const ATTACHMENT = /\/attachments\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/g;

const ACTIONS_JOB = /\/actions\/runs\/(\d+)\/jobs\/(\d+)/;

/** An Actions job's context is "<workflow> / <job> (<event>)". */
function statusCheck(status, web) {
  const link = status.target_url?.startsWith("/") ? `${web}${status.target_url}` : (status.target_url ?? "");
  const parts = ACTIONS_JOB.test(link) ? /^(.*?) ?\/ (.+)$/.exec(status.context ?? "") : null;
  return { name: parts ? parts[2] : (status.context ?? ""), workflow: parts ? parts[1] : "", bucket: BUCKET[status.status] ?? "pending", link };
}

const REVIEW_STATE = { APPROVED: "approved", REQUEST_CHANGES: "changes_requested", COMMENT: "commented", PENDING: "pending", REQUEST_REVIEW: "review_requested" };

/** Forgejo has no thread object: the comments on one path and line form one conversation. */
function reviewThreads(comments) {
  const groups = new Map();
  for (const c of [...comments].sort((a, b) => a.id - b.id)) {
    const key = `${c.path}\u0000${c.position || 0}\u0000${c.original_position || 0}`;
    groups.set(key, [...(groups.get(key) ?? []), c]);
  }
  return [...groups.values()].map(([first, ...rest]) => ({
    id: String(first.id),
    resolved: Boolean(first.resolver),
    path: first.path ?? "",
    line: first.position || first.original_position || null,
    author: first.user?.login ?? "",
    comments: rest.length + 1,
    body: first.body ?? "",
    replies: rest.map((c) => ({ author: c.user?.login ?? "", created: c.created_at ?? "", body: c.body ?? "" })),
  }));
}

function ruleFacts(branch, { protected: isProtected, enable_status_check: checksOn, status_check_contexts: contexts, required_approvals: reviews }, protection) {
  if (!isProtected) return { branch, requiredChecks: [], checksComplete: true, strict: false, reviews: 0, mergeQueue: false, unread: [] };
  const named = checksOn ? (contexts ?? []) : [];
  const anyStatus = checksOn && named.length === 0;
  return {
    branch,
    requiredChecks: named,
    checksComplete: !anyStatus,
    strict: protection.refused ? null : Boolean(protection.body.block_on_outdated_branch),
    reviews: reviews ?? null,
    mergeQueue: false,
    unread: [
      ...(anyStatus ? ["the rule requires every reported status to pass but names no check, so a PR with no status yet can merge"] : []),
      ...(protection.refused ? [`branch protection could not be read, so its up-to-date rule is unknown: ${protection.refused}`] : []),
    ],
  };
}

function scheduledMerge(timeline) {
  const events = timeline.filter((e) => e.type === "pull_scheduled_merge" || e.type === "pull_cancel_scheduled_merge");
  return events.at(-1)?.type === "pull_scheduled_merge";
}

function logTail(log) {
  const lines = log.trimEnd().split("\n").map((line) => line.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z /, ""));
  return lines.slice(-60).join("\n");
}

const draftTitle = (title) => (DRAFT_PREFIX.test(title) ? title : `WIP: ${title}`);
const comment = (c) => ({ id: c.id, author: c.user?.login ?? "", created: c.created_at ?? "", body: c.body ?? "" });
const issueRef = (i) => ({ number: i.number, state: i.state, title: i.title ?? "" });
const logins = (users) => (users ?? []).map((u) => u.login);
const enc = encodeURIComponent;

function landingRecord(pr, target, autoMerge) {
  return {
    pullRequestId: String(pr.id),
    state: pr.merged ? "MERGED" : pr.state.toUpperCase(),
    revision: {
      context: { owner: target.owner, repo: target.repo, number: pr.number },
      headRefOid: pr.head.sha,
      baseRefName: pr.base.ref,
      baseRefOid: pr.base.sha,
    },
    pending: { autoMerge, queueEntryId: null },
    mergeCommitOid: pr.merged ? pr.merge_commit_sha : null,
  };
}

function landingCommand(argv) {
  if (/^\d+$/.test(argv[0] ?? "")) return { name: "inspect", pr: Number(argv[0]), repo: undefined, extra: argv.slice(1) };
  const [name, ...rest] = argv;
  if (name !== "inspect" && name !== "cancel-pending") throw new ForgeError("USAGE", `forge pr landing takes <number>, inspect, or cancel-pending, got ${name ?? "nothing"}`, ["forge pr landing <number>", "forge pr landing cancel-pending --record <file>"]);
  try {
    const { values, positionals } = parseArgs({ args: rest, options: { pr: { type: "string" }, repo: { type: "string" }, record: { type: "string" } }, strict: true, allowPositionals: true });
    return { name, pr: values.pr && Number(values.pr), repo: values.repo, record: values.record, extra: positionals };
  } catch (error) {
    throw new ForgeError("USAGE", error.message.split("\n")[0], ["forge pr landing <number>", "forge pr landing cancel-pending --record <file>"]);
  }
}

function httpError(status, message, what, web) {
  const text = message || `HTTP ${status}`;
  if (status === 401) return new ForgeError("AUTH", `${web} refused FORGEJO_TOKEN`, [`Create a token at ${web}/user/settings/applications with the read:user, write:repository, and write:issue scopes, then export it as FORGEJO_TOKEN`]);
  if (status === 403) return new ForgeError("FORBIDDEN", text, ["The token needs the read:user, write:repository, and write:issue scopes, and the account needs access to the repository"]);
  if (status === 404) return new ForgeError("NOT_FOUND", `${what} not found`);
  if (status === 409 && HEAD_OUT_OF_DATE.test(text)) return new ForgeError("HEAD_MOVED", "the PR head is no longer the SHA you passed with --head, so the forge refused the merge");
  if (status === 409) return new ForgeError("CONFLICT", text);
  if (status === 422) return new ForgeError("VALIDATION", text);
  if (status === 429) return new ForgeError("RATE_LIMITED", "Forgejo rate limit hit", ["Wait a minute, then retry"]);
  return new ForgeError("FORGE_ERROR", `HTTP ${status}: ${text}`);
}

/** @param {import("../core.mjs").ForgeConfig} config */
export function createForgejoAdapter(config) {
  const host = config.pinned?.host ?? config.host;
  const web = webUrl(host);
  const origin = config.owner ? { owner: config.owner, repo: config.repo } : undefined;
  let target;
  let major;

  function git(args) {
    try {
      return execFileSync("git", args, { cwd: config.cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    } catch {
      return undefined;
    }
  }

  function upstreamRemote() {
    const url = git(["remote", "get-url", "upstream"]);
    const found = url && resolveForge({ forge: { type: "forgejo", host: config.host } }, undefined, [url], sshHostsFor(url));
    return found?.owner ? { owner: found.owner, repo: found.repo } : undefined;
  }

  // gh picks an upstream remote before origin, so a fork checkout reaches the
  // same repository on both forges.
  function repo() {
    target ??= config.pinned ?? upstreamRemote() ?? origin;
    if (!target) {
      throw new ForgeError("USAGE", `cannot tell which repository on ${host} to act on: neither origin nor upstream is a ${host} remote`, ["Pass --repo <owner/name>", "Or run forge inside a checkout of that repository"]);
    }
    return target;
  }

  const repoPath = () => `/repos/${enc(repo().owner)}/${enc(repo().repo)}`;
  const named = () => `${repo().owner}/${repo().repo}`;

  async function request(method, path, { body, form, what = "the resource", raw = false } = {}) {
    const token = process.env.FORGEJO_TOKEN;
    const tokenHost = (process.env.FORGEJO_TOKEN_HOST || TOKEN_HOST).toLowerCase();
    const forHost = host === TOKEN_HOST ? "" : `, and export FORGEJO_TOKEN_HOST=${host}`;
    if (!token) throw new ForgeError("AUTH", "FORGEJO_TOKEN is not set", [`Create a token at ${web}/user/settings/applications with the read:user, write:repository, and write:issue scopes, then export it as FORGEJO_TOKEN${forHost}`]);
    if (host !== tokenHost) {
      throw new ForgeError("AUTH", `this checkout's remote, .agents/pdstack.json, or --repo names ${host}, but FORGEJO_TOKEN_HOST is ${tokenHost}, and forge sends FORGEJO_TOKEN to that host only`, [
        `If you trust ${host}, export FORGEJO_TOKEN with a token from ${web}/user/settings/applications and FORGEJO_TOKEN_HOST=${host}`,
      ]);
    }
    const headers = { authorization: `token ${token}`, accept: raw ? "text/plain" : "application/json" };
    if (body !== undefined) headers["content-type"] = "application/json";
    let response;
    try {
      response = await fetch(`${web}/api/v1${path}`, {
        method, headers, body: form ?? (body === undefined ? undefined : JSON.stringify(body)), signal: config.timeout ? AbortSignal.timeout(config.timeout) : undefined,
      });
    } catch (error) {
      throw new ForgeError("FORGE_UNREACHABLE", `cannot reach ${web}: ${error.cause?.code ?? error.message}`, ["Check that the forge host in .agents/pdstack.json names the Forgejo server, and that it is up"]);
    }
    const text = (await response.text()).replaceAll(token, "<FORGEJO_TOKEN>");
    if (!response.ok) {
      let message = "";
      try {
        message = JSON.parse(text).message ?? "";
      } catch {
        message = text.trim().split("\n")[0] ?? "";
      }
      const error = httpError(response.status, message, what, web);
      error.status = response.status;
      throw error;
    }
    if (raw) return text;
    return text ? JSON.parse(text) : null;
  }

  const get = (path, options) => request("GET", path, options);

  async function collect(path, { what, keep = () => true, max = Infinity } = {}) {
    const kept = [];
    const seen = new Set();
    const key = (item) => item.id ?? JSON.stringify(item);
    for (let page = 1; ; page++) {
      const batch = (await get(`${path}${path.includes("?") ? "&" : "?"}limit=${PAGE}&page=${page}`, { what })) ?? [];
      const fresh = batch.filter((item) => !seen.has(key(item)));
      for (const item of fresh) seen.add(key(item));
      kept.push(...fresh.filter(keep));
      if (fresh.length === 0 || kept.length > max) return kept;
    }
  }

  async function serverMajor() {
    major ??= Number(/^(\d+)/.exec((await get("/version")).version)?.[1] ?? 0);
    return major;
  }

  const pullWhat = (number) => `PR #${number} in ${named()}`;
  const pull = (number) => get(`${repoPath()}/pulls/${number}`, { what: pullWhat(number) });
  const whoami = async () => (await get("/user")).login;
  const defaultBranch = async () => (await get(repoPath(), { what: `repository ${named()}` })).default_branch;
  const currentBranch = () => {
    const branch = git(["symbolic-ref", "--quiet", "--short", "HEAD"]);
    if (!branch) throw new ForgeError("USAGE", "HEAD is not on a branch, so forge cannot tell which branch you mean", ["Check out a branch, or pass the branch or PR number explicitly"]);
    return branch;
  };

  async function statusChecks(sha) {
    const statuses = [];
    for (let page = 1; ; page++) {
      const combined = await get(`${repoPath()}/commits/${sha}/status?limit=${PAGE}&page=${page}`, { what: `commit ${sha}` });
      statuses.push(...(combined.statuses ?? []));
      if (!combined.statuses?.length || statuses.length >= combined.total_count) break;
    }
    return statuses.map((s) => statusCheck(s, web));
  }

  async function jobLog(check, sha) {
    const at = ACTIONS_JOB.exec(check.link);
    if (!at) return { name: check.name, text: `no log through the API; open ${check.link || "the check on the forge"}` };
    const [, runIndex, jobIndex] = at.map(Number);
    const runs = await get(`${repoPath()}/actions/runs?head_sha=${sha}&limit=${PAGE}`);
    const run = (runs.workflow_runs ?? []).find((r) => r.index_in_repo === runIndex);
    if (!run) return { name: check.name, text: `run ${runIndex} not found; open ${check.link}` };
    const jobs = await get(`${repoPath()}/actions/runs/${run.id}/jobs`);
    const job = jobs.find((j) => ACTIONS_JOB.exec(j.html_url ?? "")?.[2] === String(jobIndex));
    if (!job) return { name: check.name, text: `job ${jobIndex} of run ${runIndex} not found; open ${check.link}` };
    return { name: check.name, text: logTail(await get(`${repoPath()}/actions/jobs/${job.id}/logs`, { raw: true })) };
  }

  async function labelIds(names) {
    if (!names.length) return [];
    const labels = await collect(`${repoPath()}/labels`, { what: `labels of ${named()}` });
    return names.map((name) => {
      const label = labels.find((l) => l.name === name) ?? labels.find((l) => l.name.toLowerCase() === name.toLowerCase());
      if (!label) throw new ForgeError("NOT_FOUND", `label ${name} does not exist in ${named()}`, [`Create the label in ${web}/${named()}/labels, or pass an existing one`]);
      return label.id;
    });
  }

  async function relabel(number, add, remove) {
    const [addIds, removeIds] = await Promise.all([labelIds(add), labelIds(remove)]);
    if (addIds.length) await request("POST", `${repoPath()}/issues/${number}/labels`, { body: { labels: addIds }, what: `#${number} in ${named()}` });
    for (const id of removeIds) {
      try {
        await request("DELETE", `${repoPath()}/issues/${number}/labels/${id}`, { what: `#${number} in ${named()}` });
      } catch (error) {
        if (error.code !== "NOT_FOUND") throw error;
      }
    }
  }

  const issueComments = (number) => collect(`${repoPath()}/issues/${number}/comments`, { what: `#${number} in ${named()}` });
  const postComment = (number, body) => request("POST", `${repoPath()}/issues/${number}/comments`, { body: { body }, what: `#${number} in ${named()}` });

  async function closeThenComment(number, path, closing) {
    try {
      await request("PATCH", path, { body: { state: "closed" }, what: `#${number} in ${named()}` });
    } catch (error) {
      if (error.status !== 412) throw error;
      throw new ForgeError("DEPENDENCIES_OPEN", `Forgejo refuses to close #${number}: it still has open dependencies`, [`Close or remove the blockers first: forge issue depend ${number}`]);
    }
    if (closing) await postComment(number, closing);
  }

  async function findOpenPr({ base, branch, owner }) {
    const [found] = await collect(`${repoPath()}/pulls?state=open`, {
      what: `PRs of ${named()}`,
      keep: (pr) => pr.head?.ref === branch && (!base || pr.base?.ref === base) && (!owner || pr.head?.repo?.owner?.login?.toLowerCase() === owner.toLowerCase()),
      max: 0,
    });
    return found;
  }

  async function deleteReplacedAssets(number, replaced, body) {
    const linked = (text) => new Set([...text.matchAll(ATTACHMENT)].map((m) => m[1]));
    const kept = linked(body);
    const stale = [...linked(replaced)].filter((uuid) => !kept.has(uuid));
    if (!stale.length) return;
    const assets = await get(`${repoPath()}/issues/${number}/assets`, { what: pullWhat(number) });
    for (const asset of assets.filter((a) => stale.includes(a.uuid))) {
      try {
        await request("DELETE", `${repoPath()}/issues/${number}/assets/${asset.id}`, { what: `attachment ${asset.name} of #${number}` });
      } catch (error) {
        if (error.code !== "NOT_FOUND") throw error;
      }
    }
  }

  async function mergeWithRetry(number, body) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await request("POST", `${repoPath()}/pulls/${number}/merge`, { body, what: pullWhat(number) });
      } catch (error) {
        if (error.status !== 405 || !/try again later/i.test(error.message)) throw error;
        if (attempt >= MERGE_RETRIES) {
          throw new ForgeError("NOT_MERGEABLE", `Forgejo kept answering "try again later" for #${number}: it does not consider the PR mergeable, which is a conflict with the base or a mergeability check that has not finished`, [`forge pr view ${number}`, "Rebase the branch on its base if it conflicts, then verify the new head and merge again"]);
        }
        await delay(1000);
      }
    }
  }

  async function inspectRecord(context) {
    const pr = await get(`/repos/${enc(context.owner)}/${enc(context.repo)}/pulls/${context.number}`, { what: `PR #${context.number} in ${context.owner}/${context.repo}` });
    const open = pr.state === "open" && !pr.merged;
    const timeline = open ? await collect(`/repos/${enc(context.owner)}/${enc(context.repo)}/issues/${context.number}/timeline`) : [];
    return landingRecord(pr, context, open && scheduledMerge(timeline));
  }

  // Forgejo deletes a schedule row with no timeline event before it tries the
  // merge, and no API tells a running merge from a failed one, so a 404 from
  // the cancel proves nothing: the timeline keeps the schedule pending.
  function landingService(context) {
    return {
      dropped: false,
      async inspect(at) {
        if (this.dropped) await delay(DROPPED_SCHEDULE_WAIT);
        return inspectRecord(at);
      },
      async disableAutoMerge() {
        try {
          await request("DELETE", `/repos/${enc(context.owner)}/${enc(context.repo)}/pulls/${context.number}/merge`, { what: `scheduled merge of #${context.number}` });
        } catch (error) {
          if (error.code !== "NOT_FOUND") throw error;
          this.dropped = true;
        }
      },
      async dequeue() {
        throw new Error("Forgejo has no merge queue");
      },
    };
  }

  return {
    name: "forgejo",
    get capabilities() {
      return { threadReply: false, threadResolve: false, autoMergeHeadGuard: false, artifacts: false, subIssues: false, ciLogs: major === undefined || major >= LOGS_SINCE, repoRules: true };
    },

    async prView({ number }) {
      let pr;
      if (number) pr = await pull(number);
      else {
        const branch = currentBranch();
        pr = await findOpenPr({ branch, owner: origin?.owner });
        if (!pr) throw new ForgeError("NOT_FOUND", `no open PR in ${named()} for branch ${branch}`, ["forge pr list --state all", "Pass the PR number"]);
      }
      const [reviews, checks] = await Promise.all([collect(`${repoPath()}/pulls/${pr.number}/reviews`), statusChecks(pr.head.sha)]);
      return pullRequest(pr, { checks, review: reviewDecision(reviews) });
    },

    async prList({ state = "open", author, head, limit = 30 }) {
      const max = Number(limit);
      const login = author === "@me" ? await whoami() : author;
      const query = new URLSearchParams({ state: state === "merged" ? "closed" : state, ...(login ? { poster: login } : {}) });
      const prs = await collect(`${repoPath()}/pulls?${query}`, {
        what: `PRs of ${named()}`,
        keep: (pr) => (state !== "merged" || pr.merged) && (!login || pr.user?.login === login) && (!head || pr.head?.ref === head),
        max,
      });
      const rows = prs.map((pr) => {
        const { number, title, state: s, draft, author: a, head: h } = pullRequest(pr);
        return { number, title, state: s, draft, author: a, head: h };
      });
      return { prs: rows.slice(0, max), more: rows.length > max };
    },

    async prCreate({ title, body, base, head, draft }) {
      const branch = head?.includes(":") ? head.split(":")[1] : (head ?? currentBranch());
      const headOwner = head?.includes(":") ? head.split(":")[0] : origin && !sameRepo(origin, repo()) ? origin.owner : undefined;
      const baseRef = base ?? (await defaultBranch());
      try {
        const pr = await request("POST", `${repoPath()}/pulls`, {
          body: { title: draft ? draftTitle(title) : title, body, base: baseRef, head: headOwner ? `${headOwner}:${branch}` : branch },
          what: `branch ${branch} or ${baseRef} in ${named()}`,
        });
        return { number: pr.number, url: pr.html_url, created: true };
      } catch (error) {
        if (error.code !== "CONFLICT") throw error;
        const existing = await findOpenPr({ base: baseRef, branch, owner: headOwner ?? repo().owner });
        if (!existing) throw error;
        return { number: existing.number, url: existing.html_url, created: false };
      }
    },

    async prEdit({ number, title, body, base, addLabel = [], removeLabel = [] }) {
      const fields = Object.fromEntries(Object.entries({ title, body, base }).filter(([, v]) => v !== undefined));
      const pr = Object.keys(fields).length ? await request("PATCH", `${repoPath()}/pulls/${number}`, { body: fields, what: pullWhat(number) }) : await pull(number);
      await relabel(number, addLabel, removeLabel);
      return { number, url: pr.html_url };
    },

    async prReady({ number }) {
      const pr = await pull(number);
      if (!pr.draft) return { number, ready: true };
      const after = await request("PATCH", `${repoPath()}/pulls/${number}`, { body: { title: pr.title.replace(DRAFT_PREFIX, "") }, what: pullWhat(number) });
      if (after.draft) throw new ForgeError("FORGE_ERROR", `Forgejo still marks #${number} as a draft`, [`This server treats another title prefix as a draft: forge pr edit ${number} --title <title without it>`]);
      return { number, ready: true };
    },

    async prClose({ number, comment: closing }) {
      const pr = await pull(number);
      if (pr.merged) throw new ForgeError("ALREADY_MERGED", "the PR is already merged, so it cannot be closed", [`forge pr view ${number}`]);
      if (pr.state === "closed") return { number, state: "closed", already: true };
      await closeThenComment(number, `${repoPath()}/pulls/${number}`, closing);
      return { number, state: "closed", already: false };
    },

    async prComment({ number, body }) {
      return { number, url: (await postComment(number, body)).html_url };
    },

    async prComments({ number, author }) {
      const login = author === "@me" ? await whoami() : author;
      return { comments: (await issueComments(number)).map(comment).filter((c) => !login || c.author === login) };
    },

    async prThreads({ number, unresolved }) {
      const reviews = await collect(`${repoPath()}/pulls/${number}/reviews`, { what: pullWhat(number) });
      const comments = [];
      for (const r of reviews.filter((r) => r.comments_count !== 0)) comments.push(...(await get(`${repoPath()}/pulls/${number}/reviews/${r.id}/comments`, { what: pullWhat(number) })));
      return { threads: reviewThreads(comments).filter((t) => !unresolved || !t.resolved) };
    },

    // A line comment is a COMMENT review with an empty body; pr threads shows it.
    async prReviews({ number }) {
      const reviews = (await collect(`${repoPath()}/pulls/${number}/reviews`, { what: pullWhat(number) }))
        .filter((r) => r.state !== "COMMENT" || r.body)
        .map((r) => ({
          id: r.id,
          author: r.user?.login ?? "",
          state: r.dismissed ? "dismissed" : (REVIEW_STATE[r.state] ?? String(r.state ?? "").toLowerCase()),
          commit: r.commit_id ?? "",
          submitted: r.submitted_at ?? "",
          body: r.body ?? "",
        }));
      return { reviews };
    },

    async prChecks({ number, logs }) {
      const pr = await pull(number);
      const [checks] = await Promise.all([statusChecks(pr.head.sha), serverMajor()]);
      if (!logs) return { checks };
      if (major < LOGS_SINCE) {
        throw new ForgeError("UNSUPPORTED", `forgejo ${major} cannot pr checks --logs: Forgejo before ${LOGS_SINCE} has no Actions job log API`, [CI_LOGS_FALLBACK]);
      }
      const failing = checks.filter((c) => c.bucket === "fail");
      return { checks, logs: await Promise.all(failing.map((c) => jobLog(c, pr.head.sha))) };
    },

    async prMerge({ number, ...args }) {
      validate("pr merge", { number, ...args });
      const method = ["squash", "merge", "rebase"].find((m) => args[m]);
      const head = args.head.toLowerCase();
      const before = await pull(number);
      if (before.merged) {
        if (before.head.sha !== head) throw new ForgeError("HEAD_MOVED", `#${number} is already merged at head ${before.head.sha}, not ${args.head}`, [`forge pr view ${number}`]);
        return { number, status: "merged", method, head: before.head.sha, already: true };
      }
      try {
        await mergeWithRetry(number, { Do: method, head_commit_id: head });
      } catch (error) {
        if (error.code === "HEAD_MOVED") throw new ForgeError("HEAD_MOVED", error.message, [`forge pr view ${number}`, "Verify the new head, then merge with --head <new-sha>"]);
        const after = await pull(number);
        if (!after.merged || after.head.sha !== head) throw error;
      }
      const after = await pull(number);
      if (!after.merged) {
        throw new ForgeError("MERGE_NOT_PROVEN", `Forgejo accepted the merge of #${number}, but the PR reads ${after.state}, not merged, at head ${after.head.sha}`, [`Read it back with forge pr view ${number} before you merge again or report it merged`]);
      }
      return { number, status: "merged", method, head: after.head.sha, already: false };
    },

    async prDiff({ number, patch }) {
      const files = (await collect(`${repoPath()}/pulls/${number}/files`, { what: pullWhat(number) })).map((f) => ({ path: f.filename, additions: f.additions, deletions: f.deletions }));
      return { files, patch: patch ? await get(`${repoPath()}/pulls/${number}.diff`, { what: pullWhat(number), raw: true }) : undefined };
    },

    async prEvidence({ number, files }) {
      const inputs = files.map((path) => {
        try {
          return { path, kind: evidenceKind(path), data: readFileSync(path) };
        } catch (error) {
          throw new ForgeError("USAGE", `cannot read ${path}: ${error.code ?? error.message}`, ["Check the path"]);
        }
      });
      const pr = await pull(number);
      if (!pr.body) throw new ForgeError("VALIDATION", `#${number} has an empty body, so there is nothing to add the evidence to`, [`Write the PR body first: forge pr edit ${number} --body-file <file>`]);
      const uploads = [];
      for (const input of inputs.filter((i) => i.kind !== "report")) {
        const form = new FormData();
        form.append("attachment", new Blob([input.data]), basename(input.path));
        try {
          const asset = await request("POST", `${repoPath()}/issues/${number}/assets`, { form, what: pullWhat(number) });
          uploads.push({ path: input.path, url: asset.browser_download_url });
        } catch (error) {
          if (error.code !== "VALIDATION") throw error;
          throw new ForgeError("VALIDATION", `Forgejo refused ${input.path}: ${error.message}`, ["Attach a PNG, a PDF, or a text file instead; the server's [attachment] ALLOWED_TYPES decides which types it takes"]);
        }
      }
      const section = evidenceSection({ head: pr.head.sha, reports: inputs.filter((i) => i.kind === "report").map((i) => i.data.toString("utf8")), uploads });
      let body, replaced;
      try {
        ({ body, replaced } = withEvidenceSection(pr.body, section));
      } catch (error) {
        throw new ForgeError("VALIDATION", error.message, [`Fix the markers in the body with forge pr edit ${number} --body-file <file>`]);
      }
      await request("PATCH", `${repoPath()}/pulls/${number}`, { body: { body }, what: pullWhat(number) });
      await deleteReplacedAssets(number, replaced, body);
      return { published: "body", where: pr.html_url, head: pr.head.sha };
    },

    async prWatch() {
      throw new ForgeError("UNSUPPORTED", "forgejo cannot pr watch: the watcher reads GitHub's check suites, merge state, and review threads", [
        "Run forge pr checks <number> once a minute until no check is pending",
        "Then read forge pr view <number> for the state, review, and mergeable lines, and forge pr threads <number> --unresolved for open review comments",
      ]);
    },

    async prLanding({ argv }) {
      const command = landingCommand(argv);
      if (command.extra.length) throw new ForgeError("USAGE", `unexpected argument: ${command.extra[0]}`, ["forge pr landing <number>"]);
      let result;
      if (command.name === "inspect") {
        if (!command.pr) throw new ForgeError("USAGE", "forge pr landing inspect needs --pr <number>", ["forge pr landing <number>"]);
        if (command.repo !== undefined && !/^[^/\s]+\/[^/\s]+$/.test(command.repo)) throw new ForgeError("USAGE", `--repo must be owner/name, got ${command.repo}`, ["forge pr landing inspect --repo <owner/name> --pr <number>"]);
        const [owner, name] = command.repo?.split("/") ?? [repo().owner, repo().repo];
        result = await inspectLanding({ inspect: inspectRecord }, { owner, repo: name, number: command.pr });
      } else {
        if (!command.record) throw new ForgeError("USAGE", "forge pr landing cancel-pending needs --record <file>", ["forge pr landing cancel-pending --record <file>"]);
        let expected;
        try {
          const saved = JSON.parse(readFileSync(command.record, "utf8"));
          if (saved?.kind !== "inspected" && saved?.kind !== "cancelled") throw new Error("it holds no successful inspection or cancellation");
          expected = parseLandingRecord(saved.record);
        } catch (error) {
          throw new ForgeError("USAGE", `cannot use the landing record ${command.record}: ${error.code ?? error.message}`, ["Save the output of forge pr landing <number> to the file first"]);
        }
        const { owner, repo: name, number } = expected.revision.context;
        const service = landingService(expected.revision.context);
        result = await cancelPending(service, expected);
        if (result.kind === "still-pending" && service.dropped) {
          result = {
            ...result,
            detail: `Forgejo has no scheduled merge for #${number} (the cancel answered 404), but its timeline still shows one, so the merge is running or failed. If ${web}/${owner}/${name}/pulls/${number} is still open at this head in a few minutes, the merge failed: reconcile by hand, and do not schedule the merge again to clear it, since that can merge the PR`,
          };
        }
      }
      process.stdout.write(`${JSON.stringify(result)}\n`);
      return { exitCode: result.kind === "inspected" || result.kind === "cancelled" ? 0 : 1 };
    },

    async issueCreate({ title, body, label = [] }) {
      const issue = await request("POST", `${repoPath()}/issues`, { body: { title, body, labels: await labelIds(label) }, what: `repository ${named()}` });
      return { number: issue.number, url: issue.html_url };
    },

    async issueView({ number }) {
      const i = await get(`${repoPath()}/issues/${number}`, { what: `issue #${number} in ${named()}` });
      return {
        number: i.number,
        title: i.title,
        state: i.state,
        author: i.user?.login ?? "",
        assignees: logins(i.assignees),
        labels: (i.labels ?? []).map((l) => l.name),
        body: i.body ?? "",
        url: i.html_url,
        comments: (await issueComments(number)).map(comment),
      };
    },

    async issueList({ state = "open", label = [], limit = 30 }) {
      const max = Number(limit);
      const query = new URLSearchParams({ type: "issues", state, ...(label.length ? { labels: label.join(",") } : {}) });
      const issues = (
        await collect(`${repoPath()}/issues?${query}`, {
          what: `issues of ${named()}`,
          keep: (i) => label.every((l) => (i.labels ?? []).some((x) => x.name === l)),
          max,
        })
      ).map((i) => ({ ...issueRef(i), labels: (i.labels ?? []).map((l) => l.name) }));
      return { issues: issues.slice(0, max), more: issues.length > max };
    },

    async issueComment({ number, body }) {
      return { number, url: (await postComment(number, body)).html_url };
    },

    async issueEdit({ number, title, body, addLabel = [], removeLabel = [], addAssignee = [], removeAssignee = [] }) {
      const fields = Object.fromEntries(Object.entries({ title, body }).filter(([, v]) => v !== undefined));
      if (addAssignee.length || removeAssignee.length) {
        const me = [...addAssignee, ...removeAssignee].includes("@me") ? await whoami() : undefined;
        const login = (name) => (name === "@me" ? me : name);
        const current = logins((await get(`${repoPath()}/issues/${number}`, { what: `issue #${number} in ${named()}` })).assignees);
        fields.assignees = [...new Set([...current, ...addAssignee.map(login)])].filter((a) => !removeAssignee.map(login).includes(a));
      }
      const issue = Object.keys(fields).length
        ? await request("PATCH", `${repoPath()}/issues/${number}`, { body: fields, what: `issue #${number} in ${named()}` })
        : await get(`${repoPath()}/issues/${number}`, { what: `issue #${number} in ${named()}` });
      await relabel(number, addLabel, removeLabel);
      return { number, url: issue.html_url };
    },

    async issueClose({ number, comment: closing, notPlanned }) {
      const issue = await get(`${repoPath()}/issues/${number}`, { what: `issue #${number} in ${named()}` });
      const reason = notPlanned ? { reason: "completed: Forgejo has no not-planned close reason" } : {};
      if (issue.state === "closed") return { number, state: "closed", already: true, ...reason };
      await closeThenComment(number, `${repoPath()}/issues/${number}`, closing);
      return { number, state: "closed", ...reason };
    },

    async issueDepend({ number, blockedBy }) {
      const path = `${repoPath()}/issues/${number}/dependencies`;
      const current = async () => (await collect(path, { what: `issue #${number} in ${named()}` })).map(issueRef);
      if (blockedBy && !(await current()).some((i) => i.number === Number(blockedBy))) {
        await request("POST", path, { body: { owner: repo().owner, repo: repo().repo, index: Number(blockedBy) }, what: `issue #${number} or #${blockedBy} in ${named()}` });
      }
      return { blockers: await current() };
    },

    async repoView() {
      const [view] = await Promise.all([get(repoPath(), { what: `repository ${named()}` }), serverMajor()]);
      return {
        repo: `${new URL(view.html_url).host}/${view.full_name}`,
        origin: origin ? `${config.host}/${origin.owner}/${origin.repo}` : null,
        defaultBranch: view.default_branch,
      };
    },

    async repoRules({ branch }) {
      const name = branch ?? (await defaultBranch());
      let found;
      try {
        found = await get(`${repoPath()}/branches/${enc(name)}`, { what: `branch ${name}` });
      } catch (error) {
        if (error.code === "NOT_FOUND") throw new ForgeError("NOT_FOUND", `branch ${name} does not exist`, ["forge repo default-branch", "Pass --repo <owner/name> when it lives in another repository"]);
        throw error;
      }
      let protection = { body: {} };
      if (found.protected) {
        try {
          protection = { body: await get(`${repoPath()}/branch_protections/${enc(found.effective_branch_protection_name)}`) };
        } catch (error) {
          if (!["FORBIDDEN", "NOT_FOUND"].includes(error.code)) throw error;
          protection = { refused: error.code === "FORBIDDEN" ? "reading it needs repository admin" : error.message };
        }
      }
      return repoRules(ruleFacts(name, found, protection));
    },

    repoDefaultBranch: defaultBranch,

    repoWhoami: whoami,
  };
}
