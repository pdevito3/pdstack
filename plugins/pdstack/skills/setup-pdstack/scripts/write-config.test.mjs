import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { projectConfig } from "./write-config.mjs";

const script = join(import.meta.dirname, "write-config.mjs");
const dir = mkdtempSync(join(tmpdir(), "pdstack-write-config-"));
after(() => rmSync(dir, { recursive: true, force: true }));
for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE", "GIT_PREFIX"]) delete process.env[name];
process.env.GIT_CEILING_DIRECTORIES = dir;

const github = { type: "github", host: "github.com" };

describe("projectConfig", () => {
  const cases = {
    "drops every key at its default": [[{}, { worktreeHome: "../app-worktrees", stackPacks: [] }, github], {}],
    "keeps a worktree home that is not the default": [[{}, { worktreeHome: "../wt" }, github], { worktreeHome: "../wt" }],
    "orders the packs dotnet, react, ios": [[{}, { stackPacks: ["ios", "dotnet"] }, github], { stackPacks: ["dotnet", "ios"] }],
    "keeps current planPath and forensicsDir in table order": [
      [{ forensicsDir: "/f", planPath: "/p", worktreeHome: "../wt" }, {}, github],
      { worktreeHome: "../wt", planPath: "/p", forensicsDir: "/f" },
    ],
    "drops a forge key that names what detection finds": [[{}, { forge: { type: "forgejo", host: "codeberg.org" } }, { type: "forgejo", host: "codeberg.org" }], {}],
    "drops a current forge key that detection now covers": [[{ forge: { type: "forgejo", host: "codeberg.org" } }, {}, { type: "forgejo", host: "codeberg.org" }], {}],
    "keeps a forge key that differs from detection": [
      [{}, { forge: { type: "forgejo", host: "git.example.org" } }, { type: "github", host: "git.example.org", guessed: true }],
      { forge: { type: "forgejo", host: "git.example.org" } },
    ],
    "keeps a forge key that confirms a guess": [
      [{}, { forge: { type: "github", host: "git.example.org" } }, { type: "github", host: "git.example.org", guessed: true }],
      { forge: { type: "github", host: "git.example.org" } },
    ],
  };
  for (const [name, [[current, choices, detected], expected]] of Object.entries(cases)) {
    test(name, () => assert.deepEqual(projectConfig(current, choices, { repo: "app", detected }), expected));
  }
});

function repo(name, remote) {
  const path = join(dir, name);
  mkdirSync(path);
  execFileSync("git", ["init", "-q", path]);
  if (remote) execFileSync("git", ["-C", path, "remote", "add", "origin", remote]);
  return path;
}

const home = join(dir, "home");
mkdirSync(home);
const run = (cwd, args) => {
  const r = spawnSync(process.execPath, [script, ...args], { cwd, encoding: "utf8", env: { ...process.env, HOME: home, USERPROFILE: home } });
  return { status: r.status, out: r.stdout, err: r.stderr };
};
const config = (path) => readFileSync(join(path, ".agents", "pdstack.json"), "utf8");

describe("write-config.mjs", () => {
  test("writes no file on a Codeberg remote, because detection finds forgejo", () => {
    const cwd = repo("codeberg", "git@codeberg.org:alice/notes.git");
    assert.equal(run(cwd, ["--detect"]).out, "forgejo codeberg.org\n");
    const r = run(cwd, ["--forge", "forgejo", "--stack-packs", ""]);
    assert.deepEqual([r.status, r.out], [0, "no key differs from its default, so .agents/pdstack.json is not made\n"]);
  });

  test("writes the forge key with its host on a self-hosted remote, and the same bytes on a second run", () => {
    const cwd = repo("self-hosted", "https://git.example.org/team/app.git");
    assert.match(run(cwd, ["--detect"]).out, /^github git\.example\.org \(guessed: /);
    const args = ["--forge", "forgejo", "--worktree-home", "../trees", "--stack-packs", "react,dotnet"];
    assert.equal(run(cwd, args).status, 0);
    const first = config(cwd);
    assert.equal(first, '{\n  "worktreeHome": "../trees",\n  "stackPacks": [\n    "dotnet",\n    "react"\n  ],\n  "forge": {\n    "type": "forgejo",\n    "host": "git.example.org"\n  }\n}\n');
    const second = run(cwd, args);
    assert.equal(second.out, "unchanged .agents/pdstack.json\n");
    assert.equal(config(cwd), first);
    assert.equal(run(cwd, []).out, second.out, "a run with no choices keeps the current values");
  });

  test("--detect reports the project forge key, so a second setup run does not ask about the guess again", () => {
    const cwd = repo("configured", "https://git.example.org/team/app.git");
    assert.equal(run(cwd, ["--forge", "forgejo"]).status, 0);
    assert.equal(run(cwd, ["--detect"]).out, "forgejo git.example.org (configured: the forge key of .agents/pdstack.json)\n");
  });

  test("writes the other keys on a GitLab origin, which has no detected forge", () => {
    const cwd = repo("gitlab", "https://gitlab.com/team/app.git");
    assert.equal(run(cwd, ["--detect"]).status, 1);
    assert.equal(run(cwd, ["--stack-packs", "react"]).status, 0);
    assert.equal(config(cwd), '{\n  "stackPacks": [\n    "react"\n  ]\n}\n');
    assert.equal(run(cwd, ["--forge", "github"]).status, 2, "a forge key needs --forge-host with no detected host");
  });

  test("refuses an unknown forge type and writes nothing", () => {
    const cwd = repo("bad-type", "https://git.example.org/team/app.git");
    const r = run(cwd, ["--forge", "gitlab"]);
    assert.equal(r.status, 1);
    assert.match(r.err, /config\.forge\.type is not one of github, forgejo/);
    assert.throws(() => config(cwd));
  });

  test("--user writes only the forge key of the user config and keeps its other keys", () => {
    mkdirSync(join(home, ".agents"), { recursive: true });
    writeFileSync(join(home, ".agents", "pdstack.json"), '{ "worktreeHome": "../w" }');
    const r = run(dir, ["--user", "--forge", "forgejo"]);
    assert.equal(r.status, 0, r.err);
    assert.equal(readFileSync(join(home, ".agents", "pdstack.json"), "utf8"), '{\n  "worktreeHome": "../w",\n  "forge": {\n    "type": "forgejo"\n  }\n}\n');
    assert.equal(run(dir, ["--user", "--stack-packs", "react"]).status, 2);
  });

  test("exits 2 on an unknown flag", () => {
    assert.equal(run(dir, ["--nope"]).status, 2);
  });
});
