import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { checkout, fakeForgejo, recorded, runNode } from "./test/forgejo/fake.mjs";

const skills = fileURLToPath(new URL("../../skills/", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "forge-scripts-"));
after(() => rmSync(root, { recursive: true, force: true }));

const repo = join(root, "repo");
mkdirSync(join(repo, ".agents"), { recursive: true });
execFileSync("git", ["init", "-q", repo]);
execFileSync("git", ["-C", repo, "remote", "add", "origin", "https://codeberg.org/acme/widgets.git"]);
writeFileSync(join(repo, ".agents", "pdstack.json"), JSON.stringify({ forge: { type: "forgejo", host: "codeberg.org" } }));
const transcripts = join(root, "transcripts");
mkdirSync(transcripts);

const runGit = (dir, ...args) => promisify(execFile)("git", ["-C", dir, ...args]);

const run = (script, args) =>
  spawnSync(process.execPath, [join(skills, script), ...args], { cwd: repo, encoding: "utf8", env: { ...process.env, HOME: root, FORGEJO_TOKEN: "" } });

describe("scripts on Forgejo", () => {
  for (const [script, args, status] of [
    ["pdmode/scripts/post-merge-cleanup.mjs", ["7"], 2],
    ["merge-risk/scripts/signals.mjs", ["--pr", "7"], 1],
  ]) {
    test(`${script} ${args.join(" ")} reads the PR through the Forgejo adapter, which says how to get a token`, () => {
      const result = run(script, args);
      assert.equal(result.status, status, result.stderr);
      assert.match(result.stderr, /FORGEJO_TOKEN is not set/);
    });
  }

  test("watch-pr is refused with the polling fallback", () => {
    const result = run("pdmode/scripts/watch-pr/watch-pr", ["--pr", "7", "--status-only"]);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /forgejo cannot pr watch/);
    assert.match(result.stderr, /forge pr checks <number> once a minute/);
    assert.equal(result.stdout, "");
  });

  test("ship-pr inspect reads the PR's pending merges from Forgejo", async () => {
    const fake = await fakeForgejo([
      ["GET", /^\/api\/v1\/repos\/forge\/fixture\/pulls\/1$/, recorded("pull.open")],
      ["GET", /^\/api\/v1\/repos\/forge\/fixture\/issues\/1\/timeline/, recorded("timeline.scheduled")],
    ]);
    try {
      const dir = await checkout(root, fake);
      const result = await runNode(join(skills, "pdmode/scripts/watch-pr/ship-pr"), ["inspect", "--repo", "forge/fixture", "--pr", "1"], { cwd: dir, tokenHost: fake.host });
      assert.equal(result.status, 0, result.err);
      const { kind, record } = JSON.parse(result.out);
      assert.equal(kind, "inspected");
      assert.equal(record.pending.autoMerge, true);
    } finally {
      await fake.close();
    }
  });

  test("worktree-audit fills the PR column from Forgejo's PR list", async () => {
    const fake = await fakeForgejo([
      ["GET", /^\/api\/v1\/user$/, recorded("user")],
      ["GET", /^\/api\/v1\/repos\/forge\/fixture\/pulls\?/, recorded("pulls")],
    ]);
    try {
      const dir = await checkout(root, fake);
      await runGit(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "base");
      await runGit(dir, "worktree", "add", "-q", "-b", "feat/two", join(dir, "..", `${basename(dir)}-two`));
      const result = await runNode(join(skills, "pdmode/scripts/worktree-audit.mjs"), [dir, transcripts], { cwd: dir, tokenHost: fake.host });
      assert.equal(result.status, 0, result.err);
      assert.doesNotMatch(result.err, /forge pr list failed/);
      assert.match(result.out, /\t#2\/MERGED\t/);
    } finally {
      await fake.close();
    }
  });
});

describe("scripts on GitHub", { skip: process.platform === "win32" ? "needs a shebang script as gh" : false }, () => {
  test("worktree-audit fills the PR column from forge pr list in the repository it audits, run from elsewhere", () => {
    const dir = join(root, "github");
    const bin = join(dir, "bin");
    const main = join(dir, "repo");
    mkdirSync(bin, { recursive: true });
    execFileSync("git", ["init", "-q", "--initial-branch=main", main]);
    execFileSync("git", ["-C", main, "remote", "add", "origin", "https://github.com/acme/widgets.git"]);
    execFileSync("git", ["-C", main, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "base"]);
    execFileSync("git", ["-C", main, "worktree", "add", "-q", "-b", "feat/x", join(dir, "feat")]);
    const prs = [{ number: 5, title: "x", state: "OPEN", isDraft: false, author: { login: "octo" }, headRefName: "feat/x", headRefOid: "a".repeat(40) }];
    writeFileSync(join(bin, "gh"), `#!${process.execPath}\nif (process.argv[2] === "pr" && process.argv[3] === "list" && process.cwd() === ${JSON.stringify(realpathSync(main))}) process.stdout.write(${JSON.stringify(JSON.stringify(prs))});\nelse process.exit(1);\n`);
    chmodSync(join(bin, "gh"), 0o755);
    const result = spawnSync(process.execPath, [join(skills, "pdmode/scripts/worktree-audit.mjs"), main, transcripts], {
      cwd: root, encoding: "utf8", env: { ...process.env, HOME: root, PATH: `${bin}${delimiter}${process.env.PATH}` },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stderr, /forge pr list failed/);
    assert.match(result.stdout, /\t#5\/OPEN\t.*\thold-open-pr\t.*feat\n/);
  });
});
