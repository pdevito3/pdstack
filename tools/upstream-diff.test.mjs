import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { GIT_ENV, Upstreams } from "./lib/provenance.mjs";
import { applyPin, buildFeedReport, collectUpstreamDiff, copiedFolders, copiedFromPstackClaude, createMapper, movedPins, parseLog, renderMarkdown } from "./lib/upstream-diff.mjs";

const CURSOR = "cursor/plugins";
const PC = "michael-denyer/pstack-claude";
const MATT = "mattpocock/skills";
const HUMANLAYER = "humanlayer/skills";
const RENAMES = [["poteto-mode", "pdstack"], ["pstack:", "pdstack:"]];

function git(cwd, ...args) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8", env: GIT_ENV }).trim();
}

function write(root, files) {
  for (const [path, text] of Object.entries(files)) {
    const full = join(root, path);
    if (text === null) {
      rmSync(full);
      continue;
    }
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, text);
  }
}

function commit(repo, message, files) {
  write(repo, files);
  git(repo, "add", "-A");
  git(repo, "commit", "--quiet", "-m", message);
  return git(repo, "rev-parse", "HEAD");
}

function newRepo(dir) {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "--quiet", "-b", "main");
  return dir;
}

// Four fake upstreams, their clones in an upstreams folder, and a pdstack repo.
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "pdstack-upstream-"));
  const cursor = newRepo(join(root, "src", "cursor"));
  const pc = newRepo(join(root, "src", "pstack-claude"));
  const matt = newRepo(join(root, "src", "matt"));
  const humanlayer = newRepo(join(root, "src", "humanlayer"));
  const c = {};
  const p = {};
  const m = {};
  const h = {};

  c.base = commit(cursor, "init", {
    "pstack/skills/poteto-mode/SKILL.md": "mode v1\n",
    "pstack/README.md": "readme\n",
    "other/x.md": "x\n",
  });
  c.mode = commit(cursor, "pstack: change mode", { "pstack/skills/poteto-mode/SKILL.md": "mode v2 pstack:deslop\n" });
  c.added = commit(cursor, "pstack: add a skill", { "pstack/skills/new-skill/SKILL.md": "new\n", "other/x.md": "x2\n" });
  c.outside = commit(cursor, "other: change x", { "other/x.md": "x3\n" });

  const upstreamJson = (sha, exclude = []) => JSON.stringify({ components: { pstack: { upstreamPath: "pstack", sha, exclude } } });
  p.base = commit(pc, "init", {
    "plugins/pstack/skills/poteto-mode/SKILL.md": "mode v1\n",
    "plugins/pstack/skills/deslop/SKILL.md": "deslop v1\n",
    "plugins/pstack/skills/bro/SKILL.md": "bro\n",
    "tools/forks.json": "{}\n",
    "tools/upstream.json": upstreamJson(c.base),
  });
  // Names the cursor sha only in the body, as pstack-claude 71e0798 does.
  p.sync = commit(pc, `Sync upstream pstack v1: change mode (#1)\n\n* Sync pstack to upstream v1 (${c.mode.slice(0, 7)})`, {
    "plugins/pstack/skills/poteto-mode/SKILL.md": "mode v2 pstack:deslop\n",
    "tools/upstream.json": upstreamJson(c.mode),
  });
  p.own = commit(pc, "Tighten deslop and drop bro (#2)", {
    "plugins/pstack/skills/deslop/SKILL.md": "deslop v2\n",
    "plugins/pstack/skills/bro/SKILL.md": null,
    "tools/forks.json": JSON.stringify({ pstack: { "plugins/pstack/skills/deslop/SKILL.md": { kind: "policy", why: "Port rule." } } }),
    "tools/upstream.json": upstreamJson(c.mode, ["assets/"]),
  });

  m.base = commit(matt, "init", { "skills/productivity/wait-what/SKILL.md": "wait v1\n", "skills/other/z.md": "z\n" });
  m.change = commit(matt, "wait-what: add extra", { "skills/productivity/wait-what/SKILL.md": "wait v2\n", "skills/productivity/wait-what/EXTRA.md": "extra\n" });

  h.base = commit(humanlayer, "init", { "plugins/show-me/skills/show-me/SKILL.md": "show v1\n" });

  const upstreamsDir = join(root, "upstreams");
  mkdirSync(upstreamsDir);
  git(upstreamsDir, "clone", "--quiet", "--no-checkout", cursor, "cursor__plugins");
  git(upstreamsDir, "clone", "--quiet", "--no-checkout", pc, "michael-denyer__pstack-claude");
  git(upstreamsDir, "clone", "--quiet", "--no-checkout", matt, "mattpocock__skills");
  git(upstreamsDir, "clone", "--quiet", "--no-checkout", humanlayer, "humanlayer__skills");

  const repo = join(root, "pdstack");
  write(repo, {
    "plugins/pdstack/skills/pdstack/SKILL.md": "mode v1\n",
    "plugins/pdstack/skills/deslop/SKILL.md": "deslop local\n",
    "plugins/pdstack/skills/wait-what/SKILL.md": "wait v1\n",
    "plugins/pdstack/skills/show-me/SKILL.md": "show v1\n",
    "provenance.json": `${JSON.stringify(
      {
        feeds: { [CURSOR]: c.base, [PC]: p.base, [MATT]: m.base, [HUMANLAYER]: h.base },
        renames: RENAMES,
        pins: {
          "plugins/pdstack/skills/pdstack/SKILL.md": { source: PC, path: "plugins/pstack/skills/poteto-mode/SKILL.md", sha: p.base, status: "renamed" },
          "plugins/pdstack/skills/deslop/SKILL.md": { source: PC, path: "plugins/pstack/skills/deslop/SKILL.md", sha: p.base, status: "modified", why: "Local rule." },
          "plugins/pdstack/skills/wait-what/SKILL.md": { source: MATT, path: "skills/productivity/wait-what/SKILL.md", sha: m.base, status: "verbatim" },
          "plugins/pdstack/skills/show-me/SKILL.md": { source: HUMANLAYER, path: "plugins/show-me/skills/show-me/SKILL.md", sha: h.base, status: "verbatim" },
        },
      },
      null,
      2,
    )}\n`,
  });
  return { repo, upstreams: new Upstreams(upstreamsDir), cursor, pc, c, p, m };
}

const files = (change) => change.files.map((f) => [f.change, f.path, f.local.map((l) => [l.path, l.pin?.status ?? null, l.exists])]);

test("movedPins returns each component whose cursor pin moved, with its new sha", () => {
  const at = (pstack, extra = {}) => ({ components: { pstack: { sha: pstack, exclude: [] }, "cursor-team-kit": { sha: "k1" }, ...extra } });
  assert.deepEqual(movedPins(at("a1"), at("b2")), [{ component: "pstack", sha: "b2" }]);
  assert.deepEqual(movedPins(at("a1"), { components: { ...at("a1").components, pstack: { sha: "a1", exclude: ["assets/"] } } }), []);
  assert.deepEqual(movedPins(at("a1"), at("b2", { thermos: { sha: "t1" } })), [{ component: "pstack", sha: "b2" }, { component: "thermos", sha: "t1" }]);
  assert.deepEqual(movedPins(null, at("a1")), [{ component: "pstack", sha: "a1" }, { component: "cursor-team-kit", sha: "k1" }]);
  assert.deepEqual(movedPins(at("a1"), null), []);
});

test("copiedFromPstackClaude follows spec section 4", () => {
  for (const path of ["skills/deslop/SKILL.md", "skills/statechart/scripts/lean/ir.ts", "skills/poteto-mode/scripts/watch-pr/head-checks.ts", "skills/poteto-mode/scripts/resume.mjs", "skills/poteto-mode/references/pi-tools.md", "pi/hc-child.ts", "agents/poteto-agent.md", "models.json"]) {
    assert.equal(copiedFromPstackClaude(path), true, path);
  }
  for (const path of ["skills/bro/SKILL.md", "skills/poteto-mode/references/omp-tools.md", "skills/setup-pstack/references/runtimes.md", "skills/statechart/scripts/bun.lock", "skills/poteto-mode/scripts/bootstrap.ts", "hooks/session-start.sh", "README.md", ".codex-plugin/plugin.json"]) {
    assert.equal(copiedFromPstackClaude(path), false, path);
  }
});

test("a file in a copied folder with no pin reads so whether added or modified", () => {
  const map = createMapper({ renames: RENAMES, pins: {} }, () => false);
  const feed = buildFeedReport({
    source: PC,
    from: "a".repeat(40),
    to: "b".repeat(40),
    folders: [],
    map,
    commits: [{
      sha: "c".repeat(40),
      date: "2026-12-01T00:00:00Z",
      subject: "Port changes",
      files: [
        { path: "plugins/pstack/pi/hc-child.ts", change: "modified" },
        { path: "plugins/pstack/skills/poteto-mode/scripts/watch-pr/head-checks.ts", change: "deleted" },
        { path: "plugins/pstack/skills/statechart/scripts/lean/ir.ts", change: "added" },
        { path: "plugins/pstack/hooks/session-start.sh", change: "modified" },
        { path: "plugins/pstack/skills/poteto-mode/references/omp-tools.md", change: "added" },
      ],
    }],
  });
  const rows = renderMarkdown({ feeds: [feed] }).split("\n").filter((line) => /^\| (added|modified|deleted) /.test(line));
  assert.deepEqual(rows, [
    "| modified | `plugins/pstack/pi/hc-child.ts` | `plugins/pdstack/pi/hc-child.ts` | in a copied folder, no pin |",
    "| deleted | `plugins/pstack/skills/poteto-mode/scripts/watch-pr/head-checks.ts` | `plugins/pdstack/skills/pdstack/scripts/watch-pr/head-checks.ts` | in a copied folder, no pin |",
    "| added | `plugins/pstack/skills/statechart/scripts/lean/ir.ts` | `plugins/pdstack/skills/statechart/scripts/lean/ir.ts` | new upstream file, no pin |",
    "| modified | `plugins/pstack/hooks/session-start.sh` | - | not copied |",
    "| added | `plugins/pstack/skills/poteto-mode/references/omp-tools.md` | - | not copied |",
  ]);
});

test("parseLog groups files under their commit", () => {
  const text = "\x1eaaa\x1f2026-10-20T00:00:00Z\x1ffirst\n\nM\tpstack/a.md\nA\tpstack/b.md\n\x1ebbb\x1f2026-10-21T00:00:00Z\x1fsecond\n\nD\tpstack/a.md\n";
  assert.deepEqual(parseLog(text), [
    { sha: "aaa", date: "2026-10-20T00:00:00Z", subject: "first", files: [{ path: "pstack/a.md", change: "modified" }, { path: "pstack/b.md", change: "added" }] },
    { sha: "bbb", date: "2026-10-21T00:00:00Z", subject: "second", files: [{ path: "pstack/a.md", change: "deleted" }] },
  ]);
});

test("copiedFolders derives pinned folders and fixes the cursor folders", () => {
  const provenance = {
    pins: {
      a: { source: PC, path: "plugins/pstack/skills/x/SKILL.md" },
      b: { source: PC, path: "plugins/pstack/models.json" },
      c: { source: MATT, path: "skills/productivity/wait-what/SKILL.md" },
    },
  };
  assert.deepEqual(copiedFolders(provenance, PC), ["plugins/pstack/models.json", "plugins/pstack/skills"]);
  assert.deepEqual(copiedFolders(provenance, MATT), ["skills/productivity/wait-what"]);
  assert.deepEqual(copiedFolders(provenance, CURSOR), ["pstack/", "cursor-team-kit/skills/", "thermos/"]);
});

test("createMapper maps through pins, the pstack-claude rule, and pin folders", () => {
  const pin = { source: PC, path: "plugins/pstack/skills/poteto-mode/SKILL.md", status: "renamed" };
  const mattPin = { source: MATT, path: "skills/productivity/wait-what/SKILL.md", status: "verbatim" };
  const map = createMapper(
    { renames: RENAMES, pins: { "plugins/pdstack/skills/pdstack/SKILL.md": pin, "plugins/pdstack/skills/wait-what/SKILL.md": mattPin } },
    () => false,
  );
  assert.deepEqual(map(CURSOR, "pstack/skills/poteto-mode/SKILL.md"), [{ path: "plugins/pdstack/skills/pdstack/SKILL.md", pin, exists: false, copied: true }]);
  assert.deepEqual(map(CURSOR, "thermos/skills/thermos/SKILL.md"), [{ path: "plugins/pdstack/skills/thermos/SKILL.md", pin: null, exists: false, copied: true }]);
  assert.deepEqual(map(CURSOR, "cursor-team-kit/skills/deslop/SKILL.md"), [{ path: "plugins/pdstack/skills/deslop/SKILL.md", pin: null, exists: false, copied: true }]);
  assert.deepEqual(map(CURSOR, "other/x.md"), []);
  assert.deepEqual(map(PC, "plugins/pstack/skills/poteto-mode/references/new.md"), [{ path: "plugins/pdstack/skills/pdstack/references/new.md", pin: null, exists: false, copied: true }]);
  assert.deepEqual(map(PC, "tools/sync.mjs"), []);
  assert.deepEqual(map(PC, "plugins/pstack/hooks/session-start.sh"), []);
  assert.deepEqual(map(MATT, "skills/productivity/wait-what/EXTRA.md"), [{ path: "plugins/pdstack/skills/wait-what/EXTRA.md", pin: null, exists: false, copied: false }]);
  assert.deepEqual(map(MATT, "skills/other/z.md"), []);
});

test("collectUpstreamDiff groups each feed by commit with translation state and mapped files", () => {
  const { repo, upstreams, c, p, m } = fixture();
  const report = collectUpstreamDiff({ repoRoot: repo, upstreams });
  const [cursor, pc, matt, humanlayer] = report.feeds;

  assert.equal(cursor.from, c.base);
  assert.equal(cursor.to, c.outside);
  assert.deepEqual(cursor.changes.map((x) => x.sha), [c.mode, c.added]);
  assert.equal(cursor.changes[0].translation.state, "translated");
  assert.equal(cursor.changes[0].translation.by.sha, p.sync);
  assert.equal(cursor.changes[0].translation.by.reviewed, false);
  assert.equal(cursor.changes[1].translation.state, "not translated");
  assert.deepEqual(files(cursor.changes[0]), [["modified", "pstack/skills/poteto-mode/SKILL.md", [["plugins/pdstack/skills/pdstack/SKILL.md", "renamed", true]]]]);
  assert.deepEqual(files(cursor.changes[1]), [["added", "pstack/skills/new-skill/SKILL.md", [["plugins/pdstack/skills/new-skill/SKILL.md", null, false]]]]);

  assert.deepEqual(pc.folders, ["plugins/pstack/skills"]);
  assert.deepEqual(pc.changes.map((x) => [x.sha, x.kind, x.syncOf]), [[p.sync, "sync", [c.mode]], [p.own, "own", undefined]]);
  assert.deepEqual(files(pc.changes[1]), [
    ["deleted", "plugins/pstack/skills/bro/SKILL.md", []],
    ["modified", "plugins/pstack/skills/deslop/SKILL.md", [["plugins/pdstack/skills/deslop/SKILL.md", "modified", true]]],
  ]);
  assert.equal(pc.changes[1].files[1].forkReason, "Port rule.");
  assert.equal(pc.changes[1].files[0].forkReason, undefined);

  assert.deepEqual(matt.changes.map((x) => x.sha), [m.change]);
  assert.deepEqual(files(matt.changes[0]), [
    ["added", "skills/productivity/wait-what/EXTRA.md", [["plugins/pdstack/skills/wait-what/EXTRA.md", null, false]]],
    ["modified", "skills/productivity/wait-what/SKILL.md", [["plugins/pdstack/skills/wait-what/SKILL.md", "verbatim", true]]],
  ]);

  assert.deepEqual(humanlayer.folders, ["plugins/show-me/skills"]);
  assert.deepEqual(humanlayer.changes, []);

  const markdown = renderMarkdown(report);
  assert.match(markdown, new RegExp(`### ${c.mode.slice(0, 7)} pstack: change mode`));
  assert.match(markdown, new RegExp(`Translation: translated by ${PC} ${p.sync.slice(0, 7)}`));
  assert.match(markdown, /Translation: not translated yet/);
  assert.match(markdown, new RegExp(`Kind: sync of ${CURSOR} ${c.mode.slice(0, 7)}\n`));
  assert.match(markdown, /\| deleted \| `plugins\/pstack\/skills\/bro\/SKILL.md` \| - \| not copied \|/);
  assert.match(markdown, /\| added \| `pstack\/skills\/new-skill\/SKILL.md` \| `plugins\/pdstack\/skills\/new-skill\/SKILL.md` \| new upstream file, no pin \|/);
  assert.match(markdown, /- `plugins\/pstack\/skills\/deslop\/SKILL.md`: Port rule\./);
});

test("a cursor path that pstack-claude excludes at the feed's to sha maps to no pdstack file", () => {
  const { repo, upstreams, cursor, pc, c } = fixture();
  commit(cursor, "kit: add two skills", { "cursor-team-kit/skills/loop-on-ci/SKILL.md": "loop\n", "cursor-team-kit/skills/deslop/SKILL.md": "kit deslop\n" });
  commit(pc, "Exclude loop-on-ci from the kit", {
    "tools/upstream.json": JSON.stringify({
      components: {
        pstack: { upstreamPath: "pstack", sha: c.mode, exclude: [] },
        "cursor-team-kit": { upstreamPath: "cursor-team-kit/skills", sha: c.base, exclude: ["loop-on-ci/"] },
      },
    }),
  });
  const [cursorFeed] = collectUpstreamDiff({ repoRoot: repo, upstreams, feeds: [CURSOR] }).feeds;
  assert.deepEqual(files(cursorFeed.changes.at(-1)), [
    ["added", "cursor-team-kit/skills/deslop/SKILL.md", [["plugins/pdstack/skills/deslop/SKILL.md", "modified", true]]],
    ["added", "cursor-team-kit/skills/loop-on-ci/SKILL.md", []],
  ]);
});

test("a cursor commit is translated only by a moved pin of the component that holds its files", () => {
  const { repo, upstreams, cursor, pc, c } = fixture();
  const thermos = commit(cursor, "thermos: add", { "thermos/skills/thermos/SKILL.md": "thermos\n" });
  const sync = commit(pc, "Sync thermos", {
    "tools/upstream.json": JSON.stringify({
      components: {
        pstack: { upstreamPath: "pstack", sha: c.mode, exclude: [] },
        thermos: { upstreamPath: "thermos", sha: thermos, exclude: [] },
      },
    }),
  });
  const [cursorFeed] = collectUpstreamDiff({ repoRoot: repo, upstreams, feeds: [CURSOR] }).feeds;
  const state = (sha) => cursorFeed.changes.find((change) => change.sha === sha).translation;
  assert.equal(state(c.added).state, "not translated");
  assert.equal(state(thermos).by.sha, sync);
});

test("collectUpstreamDiff honors from and to overrides and marks reviewed syncs", () => {
  const { repo, upstreams, c, p } = fixture();
  const report = collectUpstreamDiff({ repoRoot: repo, upstreams, feeds: [CURSOR], to: { [CURSOR]: c.mode } });
  assert.deepEqual(report.feeds.map((f) => f.source), [CURSOR]);
  assert.deepEqual(report.feeds[0].changes.map((x) => x.sha), [c.mode]);

  const reviewed = collectUpstreamDiff({ repoRoot: repo, upstreams, feeds: [CURSOR], from: { [PC]: p.own } });
  assert.equal(reviewed.feeds[0].changes[0].translation.by.reviewed, true);

  const empty = collectUpstreamDiff({ repoRoot: repo, upstreams, feeds: [MATT], from: { [MATT]: "HEAD" } });
  assert.deepEqual(empty.feeds[0].changes, []);
  assert.match(renderMarkdown(empty), /No changes\./);
});

test("applyPin copies a renamed file again and moves its pin", () => {
  const { repo, upstreams, p } = fixture();
  const sha = applyPin({ repoRoot: repo, upstreams, local: "plugins/pdstack/skills/pdstack/SKILL.md", sha: p.sync.slice(0, 10) });
  assert.equal(sha, p.sync);
  assert.equal(readFileSync(join(repo, "plugins/pdstack/skills/pdstack/SKILL.md"), "utf8"), "mode v2 pdstack:deslop\n");
  const provenance = JSON.parse(readFileSync(join(repo, "provenance.json"), "utf8"));
  assert.equal(provenance.pins["plugins/pdstack/skills/pdstack/SKILL.md"].sha, p.sync);

  assert.throws(() => applyPin({ repoRoot: repo, upstreams, local: "plugins/pdstack/skills/deslop/SKILL.md", sha: p.own }), /modified pin/);
  assert.throws(() => applyPin({ repoRoot: repo, upstreams, local: "plugins/pdstack/skills/nope/SKILL.md", sha: p.own }), /no pin/);
});
