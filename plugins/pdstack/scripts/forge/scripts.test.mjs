import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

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

const run = (script, args) =>
  spawnSync(process.execPath, [join(skills, script), ...args], { cwd: repo, encoding: "utf8", env: { ...process.env, HOME: root } });

describe("scripts on a forge with no adapter", () => {
  for (const [script, args, status] of [
    ["pdmode/scripts/post-merge-cleanup.mjs", ["7"], 2],
    ["merge-risk/scripts/signals.mjs", ["--pr", "7"], 1],
    ["merge-risk/scripts/signals.mjs", [], 1],
    ["pdmode/scripts/watch-pr/watch-pr", ["--pr", "7", "--status-only"], 1],
    ["pdmode/scripts/watch-pr/ship-pr", ["inspect", "--repo", "acme/widgets", "--pr", "7"], 1],
  ]) {
    test(`${script} ${args.join(" ")} fails with the forge's unsupported error`, () => {
      const result = run(script, args);
      assert.equal(result.status, status, result.stderr);
      assert.match(result.stderr, /no forgejo adapter yet, so forge cannot reach codeberg\.org/);
      assert.equal(result.stdout, "");
    });
  }

  test("worktree-audit still prints its table, and says why the PR column is empty", () => {
    const result = run("pdmode/scripts/worktree-audit.mjs", [repo, transcripts]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^SIZE\tAGE/);
    assert.match(result.stderr, /warn: forge pr list failed; PR column will be empty: no forgejo adapter yet/);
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
