import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { GIT_ENV } from "../lib/provenance.mjs";

const script = resolve(import.meta.dirname, "publish-runbook.mjs");
const env = {
  ...GIT_ENV,
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.com",
  GIT_CONFIG_COUNT: "1",
  GIT_CONFIG_KEY_0: "commit.gpgsign",
  GIT_CONFIG_VALUE_0: "false",
};
const git = (cwd, ...args) => execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), "publish-runbook-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const remote = join(root, "remote.git");
  const work = join(root, "work");
  git(root, "init", "--quiet", "--bare", remote);
  git(root, "init", "--quiet", work);
  git(work, "commit", "--quiet", "--allow-empty", "-m", "source");
  git(work, "remote", "add", "origin", remote);
  const runbook = join(root, "runbook");
  const build = (version, files) => {
    rmSync(runbook, { recursive: true, force: true });
    for (const [path, text] of Object.entries({ "runbook.json": JSON.stringify({ id: "pdstack", version }), ...files })) {
      mkdirSync(dirname(join(runbook, path)), { recursive: true });
      writeFileSync(join(runbook, path), text);
    }
  };
  const publish = (version) =>
    spawnSync(process.execPath, [script, "--version", version, "--dir", runbook], { cwd: work, env, encoding: "utf8" });
  const branch = () => {
    const head = spawnSync("git", ["rev-parse", "--verify", "--quiet", "refs/heads/infinitary-runbook"], { cwd: remote, env, encoding: "utf8" });
    if (head.status !== 0) return null;
    return {
      commits: git(remote, "rev-list", "--parents", "refs/heads/infinitary-runbook").split("\n").map((line) => line.split(" ")),
      files: git(remote, "ls-tree", "-r", "--name-only", "refs/heads/infinitary-runbook").split("\n"),
      version: JSON.parse(git(remote, "show", "refs/heads/infinitary-runbook:runbook.json")).version,
    };
  };
  return { build, publish, branch };
}

test("the first publish creates the branch as one orphan commit whose root is the runbook", (t) => {
  const { build, publish, branch } = setup(t);
  build("0.1.0", { "skills/tdd/SKILL.md": "# tdd\n", "guide.md": "guide\n" });
  assert.equal(publish("0.1.0").status, 0);
  const published = branch();
  assert.deepEqual(published.commits.map((parents) => parents.length), [1]);
  assert.deepEqual(published.files, ["guide.md", "runbook.json", "skills/tdd/SKILL.md"]);
  assert.equal(published.version, "0.1.0");
});

test("a rerun for the same release adds no commit", (t) => {
  const { build, publish, branch } = setup(t);
  build("0.1.0", { "guide.md": "guide\n" });
  assert.equal(publish("0.1.0").status, 0);
  const before = branch().commits;
  assert.equal(publish("0.1.0").status, 0);
  assert.deepEqual(branch().commits, before);
});

test("the next release adds one commit on top, and its root drops files the build dropped", (t) => {
  const { build, publish, branch } = setup(t);
  build("0.1.0", { "guide.md": "guide\n", "skills/tdd/SKILL.md": "# tdd\n" });
  assert.equal(publish("0.1.0").status, 0);
  const [first] = branch().commits[0];
  build("0.2.0", { "guide.md": "guide, revised\n" });
  assert.equal(publish("0.2.0").status, 0);
  const published = branch();
  assert.equal(published.commits.length, 2);
  assert.deepEqual(published.commits[0].slice(1), [first]);
  assert.deepEqual(published.files, ["guide.md", "runbook.json"]);
  assert.equal(published.version, "0.2.0");
});

test("a runbook whose version is not the release version is refused", (t) => {
  const { build, publish, branch } = setup(t);
  build("0.1.0", { "guide.md": "guide\n" });
  assert.equal(publish("0.2.0").status, 1);
  assert.equal(branch(), null);
});

test("a release that is not newer than the branch is refused", (t) => {
  const { build, publish, branch } = setup(t);
  build("0.2.0", { "guide.md": "guide\n" });
  assert.equal(publish("0.2.0").status, 0);
  const before = branch().commits;
  build("0.1.0", { "guide.md": "older guide\n" });
  assert.equal(publish("0.1.0").status, 1);
  build("0.2.0", { "guide.md": "same version, other text\n" });
  assert.equal(publish("0.2.0").status, 1);
  assert.deepEqual(branch().commits, before);
});
