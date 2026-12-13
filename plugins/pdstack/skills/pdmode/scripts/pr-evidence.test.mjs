import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { after, describe, test } from "node:test";

import { evidencePaths, lostRace, markdownFor, REF, repoFromRemote } from "./pr-evidence.mjs";

const SCRIPT = join(import.meta.dirname, "pr-evidence.mjs");

describe("markdownFor", () => {
  test("embeds an image and links a video, both pinned to the commit", () => {
    assert.equal(markdownFor("o/r", "abc", "feat/x/flow.gif"), "![flow.gif](https://github.com/o/r/blob/abc/feat/x/flow.gif?raw=true)");
    assert.equal(markdownFor("o/r", "abc", "feat/x/flow.mp4"), "[flow.mp4](https://github.com/o/r/blob/abc/feat/x/flow.mp4?raw=true)");
  });

  test("encodes spaces and # in the URL and escapes brackets in the label", () => {
    assert.equal(
      markdownFor("o/r", "abc", "fix/#12-a/Screen Shot [1] (2).png"),
      "![Screen Shot \\[1\\] (2).png](https://github.com/o/r/blob/abc/fix/%2312-a/Screen%20Shot%20%5B1%5D%20%282%29.png?raw=true)",
    );
  });
});

describe("evidencePaths", () => {
  test("refuses two files with one name", () => {
    assert.throws(() => evidencePaths("k", ["a/shot.png", "b/shot.png"]), /two files share the name shot.png/);
  });

  test("uses forward slashes and refuses an empty folder", () => {
    assert.deepEqual(evidencePaths("feat\\x", ["shot.png"]), ["feat/x/shot.png"]);
    assert.throws(() => evidencePaths("", ["shot.png"]), /pass --key/);
  });
});

describe("repoFromRemote", () => {
  test("reads owner and name from HTTPS and SSH remotes", () => {
    assert.equal(repoFromRemote("https://github.com/o/r.git"), "o/r");
    assert.equal(repoFromRemote("git@github.com:o/r.git"), "o/r");
    assert.equal(repoFromRemote("ssh://git@github.com/o/r"), "o/r");
    assert.throws(() => repoFromRemote("https://user:secret@gitlab.com/o/r.git"), (error) => /not a GitHub repository: https:\/\/gitlab/.test(error.message) && !error.message.includes("secret"));
  });
});

test("lostRace tells a lost race from a real failure", () => {
  assert.equal(lostRace(" ! [rejected]        abc -> refs/pr-evidence/main (fetch first)"), true);
  assert.equal(lostRace("remote: error: File big.mp4 is 120.00 MB; this exceeds GitHub's file size limit of 100.00 MB"), false);
});

describe("pr-evidence", () => {
  const root = mkdtempSync(join(tmpdir(), "pr-evidence-test-"));
  after(() => rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
  const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", env }).trim();
  const origin = join(root, "github.com", "o", "r.git");
  const work = join(root, "work");
  mkdirSync(origin, { recursive: true });
  git(origin, "init", "--quiet", "--bare");
  git(root, "init", "--quiet", "-b", "feat/x", work);
  git(work, "remote", "add", "origin", pathToFileURL(origin).href);
  writeFileSync(join(work, "shot.png"), "png-bytes");
  writeFileSync(join(work, "flow.mp4"), "mp4-bytes");
  const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: work, encoding: "utf8", env });

  test("pushes each file under the branch name and prints its Markdown", () => {
    const result = run("shot.png", "flow.mp4");
    assert.equal(result.status, 0, result.stderr);
    const tip = git(origin, "rev-parse", REF);
    assert.equal(result.stdout, `![shot.png](https://github.com/o/r/blob/${tip}/feat/x/shot.png?raw=true)\n[flow.mp4](https://github.com/o/r/blob/${tip}/feat/x/flow.mp4?raw=true)\n`);
    assert.equal(git(origin, "show", `${REF}:feat/x/shot.png`), "png-bytes");
    assert.equal(git(origin, "branch", "--list"), "");
  });

  test("leaves the ref alone when the same files upload again", () => {
    const before = git(origin, "rev-parse", REF);
    assert.equal(run("shot.png").status, 0);
    assert.equal(git(origin, "rev-parse", REF), before);
  });

  test("keeps earlier evidence when another key uploads", () => {
    assert.equal(run("--key", "other", "shot.png").status, 0);
    assert.deepEqual(git(origin, "ls-tree", "-r", "--name-only", REF).split("\n"), ["feat/x/flow.mp4", "feat/x/shot.png", "other/shot.png"]);
  });

  test("names a missing file", () => {
    const result = run("missing.png");
    assert.equal(result.status, 1);
    assert.match(result.stderr, /no such file: missing.png/);
  });

  test("reports the remote's reason when it refuses the push", { skip: process.platform === "win32" }, () => {
    const hook = join(origin, "hooks", "pre-receive");
    writeFileSync(hook, "#!/bin/sh\necho 'File big.mp4 exceeds the size limit' >&2\nexit 1\n");
    chmodSync(hook, 0o755);
    writeFileSync(join(work, "new.png"), "new-bytes");
    const result = run("new.png");
    rmSync(hook);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /File big.mp4 exceeds the size limit/);
  });
});
