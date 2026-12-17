import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, describe, test } from "node:test";
import { detectForge, loadForge, resolveForge } from "./config.mjs";

const script = join(import.meta.dirname, "config.mjs");
const dir = mkdtempSync(join(tmpdir(), "pdstack-forge-config-"));
after(() => rmSync(dir, { recursive: true, force: true }));

// A git hook exports the GIT_ location variables, which would point every git
// call here at the outer repo, and a repo above tmpdir would hold the temp repos.
for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE", "GIT_PREFIX"]) delete process.env[name];
process.env.GIT_CEILING_DIRECTORIES = dir;

const forgejo = { forge: { type: "forgejo", host: "git.example.com" } };
const github = { forge: { type: "github" } };

describe("resolveForge", () => {
  const cases = {
    "takes the project key over the user key and the remote": [
      [forgejo, github, ["https://github.com/o/r.git"]],
      { type: "forgejo", host: "git.example.com" },
    ],
    "takes the user key over the remote": [
      [undefined, forgejo, ["https://github.com/o/r.git"]],
      { type: "forgejo", host: "git.example.com" },
    ],
    "skips a config with no forge key": [
      [{ worktreeHome: "../w" }, { stackPacks: [] }, ["https://codeberg.org/o/r"]],
      { type: "forgejo", host: "codeberg.org", owner: "o", repo: "r" },
    ],
    "detects github from github.com": [[undefined, undefined, ["git@github.com:pdevito3/pdstack.git"]], { type: "github", host: "github.com", owner: "pdevito3", repo: "pdstack" }],
    "detects forgejo from a host named for gitea": [[undefined, undefined, ["https://gitea.example.com/o/r.git"]], { type: "forgejo", host: "gitea.example.com", owner: "o", repo: "r" }],
    "detects forgejo from a host named for forgejo": [[undefined, undefined, ["ssh://git@forgejo.lan:2222/o/r.git"]], { type: "forgejo", host: "forgejo.lan", owner: "o", repo: "r" }],
    "guesses github from any other host, and says it guessed": [[undefined, undefined, ["https://git.corp.example/o/r"]], { type: "github", host: "git.corp.example", owner: "o", repo: "r", guessed: true }],
    "does not guess when a config names the type of an unknown host": [
      [{ forge: { type: "github", host: "git.corp.example" } }, undefined, ["https://git.corp.example/o/r"]],
      { type: "github", host: "git.corp.example", owner: "o", repo: "r" },
    ],
    "falls back to github with no config and no remote": [[undefined, undefined, []], { type: "github", host: "github.com" }],
    "falls back to github for a local-path remote": [[undefined, undefined, ["/srv/git/r.git"]], { type: "github", host: "github.com" }],
    "gives a configured type with no host the remote host": [
      [{ forge: { type: "forgejo" } }, undefined, ["git@git.corp.example:o/r.git"]],
      { type: "forgejo", host: "git.corp.example", owner: "o", repo: "r" },
    ],
    "gives forgejo with no host and no remote codeberg.org": [[{ forge: { type: "forgejo" } }, undefined, []], { type: "forgejo", host: "codeberg.org" }],
    "matches a configured web port to an ssh remote on the same host": [
      [{ forge: { type: "forgejo", host: "git.example.com:3000" } }, undefined, ["git@git.example.com:o/r.git"]],
      { type: "forgejo", host: "git.example.com:3000", owner: "o", repo: "r" },
    ],
    "matches a configured host to the remote host in any letter case": [
      [{ forge: { type: "forgejo", host: "Git.Example.com" } }, undefined, ["https://git.example.com/team/app.git"]],
      { type: "forgejo", host: "git.example.com", owner: "team", repo: "app" },
    ],
    "keeps owner and repo when the configured host is the remote host": [
      [forgejo, undefined, ["https://git.example.com/team/app.git"]],
      { type: "forgejo", host: "git.example.com", owner: "team", repo: "app" },
    ],
    "detects the type from the server an scp-like ssh alias names": [
      [undefined, undefined, ["git@github-alias:o/r.git"], { "github-alias": "github.com" }],
      { type: "github", host: "github.com", owner: "o", repo: "r" },
    ],
    "detects forgejo from an ssh:// alias for codeberg.org": [
      [undefined, undefined, ["ssh://git@cb:2222/o/r.git"], { cb: "Codeberg.org" }],
      { type: "forgejo", host: "codeberg.org", owner: "o", repo: "r" },
    ],
    "maps ssh.github.com to github.com, as gh does": [[undefined, undefined, ["git@gh-443:o/r.git"], { "gh-443": "ssh.github.com" }], { type: "github", host: "github.com", owner: "o", repo: "r" }],
    "maps any github.com subdomain over ssh to github.com": [[undefined, undefined, ["git@eu.github.com:o/r.git"]], { type: "github", host: "github.com", owner: "o", repo: "r" }],
    "keeps the alias when ssh names no server for it": [[undefined, undefined, ["git@github-alias:o/r.git"], {}], { type: "github", host: "github-alias", owner: "o", repo: "r", guessed: true }],
    "never maps an https host through the ssh config": [
      [undefined, undefined, ["https://github-alias/o/r.git"], { "github-alias": "codeberg.org" }],
      { type: "github", host: "github-alias", owner: "o", repo: "r", guessed: true },
    ],
    "ignores a user key with no host that would retype github.com": [
      [undefined, { forge: { type: "forgejo" } }, ["https://github.com/o/r.git"]],
      { type: "github", host: "github.com", owner: "o", repo: "r" },
    ],
    "ignores a user key with no host that would retype an alias for codeberg.org": [
      [undefined, { forge: { type: "github" } }, ["git@cb:o/r.git"], { cb: "codeberg.org" }],
      { type: "forgejo", host: "codeberg.org", owner: "o", repo: "r" },
    ],
    "keeps a user key with no host that agrees with github.com": [[undefined, github, ["https://github.com/o/r.git"]], { type: "github", host: "github.com", owner: "o", repo: "r" }],
    "applies a user key with no host to an unknown host": [
      [undefined, { forge: { type: "forgejo" } }, ["https://git.corp.example/o/r.git"]],
      { type: "forgejo", host: "git.corp.example", owner: "o", repo: "r" },
    ],
    "detects forgejo from a git+ssh:// alias for codeberg.org": [[undefined, undefined, ["git+ssh://git@cb/o/r.git"], { cb: "codeberg.org" }], { type: "forgejo", host: "codeberg.org", owner: "o", repo: "r" }],
    "keeps the remote host when ssh names an IP address for it": [
      [undefined, undefined, ["git@gitea.example.com:o/r.git"], { "gitea.example.com": "10.1.2.3" }],
      { type: "forgejo", host: "gitea.example.com", owner: "o", repo: "r" },
    ],
    "keeps codeberg.org when ssh names an IPv6 address for it": [[undefined, undefined, ["git@codeberg.org:o/r.git"], { "codeberg.org": "fd00::1" }], { type: "forgejo", host: "codeberg.org", owner: "o", repo: "r" }],
    "detects forgejo from an alias named for forgejo whose server is not": [
      [undefined, undefined, ["git@forgejo-home:o/r.git"], { "forgejo-home": "ssh.home.example" }],
      { type: "forgejo", host: "ssh.home.example", owner: "o", repo: "r" },
    ],
    "keeps owner and repo when the configured host is the alias and ssh names another server": [
      [{ forge: { type: "forgejo", host: "git.corp" } }, undefined, ["git@git.corp:o/r.git"], { "git.corp": "git-ssh.corp" }],
      { type: "forgejo", host: "git.corp", owner: "o", repo: "r" },
    ],
    "applies a user key with no host when there is no remote": [[undefined, { forge: { type: "forgejo" } }, []], { type: "forgejo", host: "codeberg.org" }],
  };
  for (const [name, [args, expected]] of Object.entries(cases)) {
    test(name, () => assert.deepEqual(resolveForge(...args), expected));
  }

  test("refuses a project key with no host that would retype github.com, and names the fix", () => {
    assert.throws(() => resolveForge({ forge: { type: "forgejo" } }, forgejo, ["git@github.com:o/r.git"]), {
      message: ".agents/pdstack.json: forge.type forgejo has no host, and origin is on github.com, a github host. Add forge.host with the forgejo server, or remove the forge key",
    });
  });

  test("takes an ssh alias named for gitlab whose server is github.com for github", () => {
    assert.deepEqual(resolveForge(undefined, undefined, ["git@gitlab-work:o/r.git"], { "gitlab-work": "github.com" }), { type: "github", host: "github.com", owner: "o", repo: "r" });
  });

  for (const url of ["https://gitlab.com/o/r.git", "git@gitlab.corp.example:o/r.git", "https://code.gitlab-ce.example/o/r.git"]) {
    test(`refuses a GitLab remote with no forge key: ${url}`, () => {
      assert.throws(() => resolveForge(undefined, undefined, [url]), /a GitLab host, and forge supports only GitHub and Forgejo/);
    });
  }

  const remotes = {
    "https with .git": ["https://github.com/o/r.git", "github.com"],
    "https with credentials": ["https://user:token@github.com/o/r", "github.com"],
    "http with a port, which it keeps": ["http://localhost:3000/o/r.git", "localhost:3000"],
    "ssh with a port, which it drops": ["ssh://git@codeberg.org:2222/o/r.git", "codeberg.org"],
    "scp-like ssh": ["git@codeberg.org:o/r.git", "codeberg.org"],
    "an upper-case host": ["https://GitHub.com/o/r", "github.com"],
  };
  for (const [name, [url, host]] of Object.entries(remotes)) {
    test(`reads the host, owner, and repo of ${name}`, () => {
      const guessed = host === "localhost:3000" ? { guessed: true } : {};
      assert.deepEqual(resolveForge(undefined, undefined, [url]), { type: host === "codeberg.org" ? "forgejo" : "github", host, owner: "o", repo: "r", ...guessed });
    });
  }
});

function repo(name, remote, project) {
  const path = join(dir, name);
  mkdirSync(path);
  execFileSync("git", ["init", "-q"], { cwd: path });
  if (remote) execFileSync("git", ["remote", "add", "origin", remote], { cwd: path });
  if (project) {
    mkdirSync(join(path, ".agents"));
    writeFileSync(join(path, ".agents", "pdstack.json"), JSON.stringify(project));
  }
  return path;
}

function home(name, config) {
  const path = join(dir, name);
  mkdirSync(join(path, ".agents"), { recursive: true });
  if (config) writeFileSync(join(path, ".agents", "pdstack.json"), typeof config === "string" ? config : JSON.stringify(config));
  return path;
}

const sshBin = join(dir, "bin");
const sshCalls = join(dir, "ssh-calls");
mkdirSync(sshBin);
writeFileSync(
  join(sshBin, "ssh"),
  `#!${process.execPath}
const { appendFileSync } = require("node:fs");
appendFileSync(${JSON.stringify(sshCalls)}, process.argv.slice(2).join(" ") + "\\n");
const hosts = JSON.parse(process.env.FAKE_SSH_HOSTS || "{}");
const host = process.argv.at(-1);
if (hosts[host] === null) process.exit(255);
console.log("user git\\nhostname " + (hosts[host] ?? host) + "\\nport 22");
`,
);
chmodSync(join(sshBin, "ssh"), 0o755);
const windows = process.platform === "win32" ? "needs a shebang script as ssh" : false;

describe("config.mjs --print", () => {
  const run = (cwd, homeDir, args = ["--print"], sshHosts = {}) => {
    writeFileSync(sshCalls, "");
    const PATH = windows ? process.env.PATH : `${sshBin}${delimiter}${process.env.PATH}`;
    const env = { ...process.env, HOME: homeDir, USERPROFILE: homeDir, PATH, FAKE_SSH_HOSTS: JSON.stringify(sshHosts) };
    const r = spawnSync(process.execPath, [script, ...args], { cwd, encoding: "utf8", env });
    return { status: r.status, out: r.stdout, err: r.stderr };
  };
  const sshLog = () => readFileSync(sshCalls, "utf8");
  const emptyHome = home("home-empty");

  test("resolves an ssh Host alias for github.com through ssh -G", { skip: windows }, () => {
    const r = run(repo("alias", "git@github-alias:pdevito3/pdstack.git"), emptyHome, ["--print"], { "github-alias": "github.com" });
    assert.deepEqual(r, { status: 0, out: "github github.com pdevito3/pdstack\n", err: "" });
    assert.equal(sshLog(), "-G -- github-alias\n");
  });

  test("detects forgejo from an ssh:// alias for codeberg.org", { skip: windows }, () => {
    const r = run(repo("alias-codeberg", "ssh://git@cb/alice/notes.git"), emptyHome, ["--print"], { cb: "codeberg.org" });
    assert.equal(r.out, "forgejo codeberg.org alice/notes\n");
  });

  test("keeps the alias host when ssh -G fails", { skip: windows }, () => {
    const r = run(repo("alias-fails", "git@github-alias:o/r.git"), emptyHome, ["--print"], { "github-alias": null });
    assert.deepEqual([r.status, r.out], [0, "github github-alias o/r\n"]);
  });

  test("never passes an https remote to ssh, even when its host has an ssh Host block", { skip: windows }, () => {
    const r = run(repo("https-aliased", "https://github-alias/o/r.git"), emptyHome, ["--print"], { "github-alias": "codeberg.org" });
    assert.deepEqual(r, { status: 0, out: "github github-alias o/r\n", err: "" });
    assert.equal(sshLog(), "");
  });

  test("ignores a user forge key with no host on a github.com remote", () => {
    const r = run(repo("user-no-host", "https://github.com/o/r.git"), home("home-no-host", { forge: { type: "forgejo" } }));
    assert.deepEqual([r.status, r.out], [0, "github github.com o/r\n"]);
  });

  test("exits 1 on a project forge key with no host on a github.com remote, and names the fix", () => {
    const r = run(repo("project-no-host", "https://github.com/o/r.git", { forge: { type: "forgejo" } }), emptyHome);
    assert.equal(r.status, 1);
    assert.match(r.err, /^error: \.agents\/pdstack\.json: forge\.type forgejo has no host.*Add forge\.host/);
  });

  test("detects forgejo from a Codeberg remote", () => {
    assert.deepEqual(run(repo("codeberg", "git@codeberg.org:alice/notes.git"), emptyHome), { status: 0, out: "forgejo codeberg.org alice/notes\n", err: "" });
  });

  test("takes the user config when the project has no forge key", () => {
    const cwd = repo("user-wins", "https://github.com/o/r.git", { worktreeHome: "../w" });
    assert.deepEqual(run(cwd, home("home-forgejo", forgejo)), { status: 0, out: "forgejo git.example.com\n", err: "" });
  });

  test("reads the project config from a subfolder of the repo", () => {
    const cwd = join(repo("project-wins", "https://github.com/o/r.git", forgejo), "src");
    mkdirSync(cwd);
    assert.equal(run(cwd, emptyHome).out, "forgejo git.example.com\n");
  });

  test("prints github outside a git repo", () => {
    const cwd = join(dir, "not-a-repo");
    mkdirSync(cwd);
    assert.equal(run(cwd, emptyHome).out, "github github.com\n");
  });

  test("exits 1 on an unknown forge type and names the file", () => {
    const cwd = repo("bad-type", undefined, { forge: { type: "gitlab" } });
    const r = run(cwd, emptyHome);
    assert.equal(r.status, 1);
    assert.match(r.err, /pdstack\.json: forge\.type is not one of github, forgejo/);
  });

  test("exits 1 on a user config that is not JSON", () => {
    const r = run(repo("bad-json"), home("home-bad", "{ forge: x }"));
    assert.equal(r.status, 1);
    assert.match(r.err, /^error: .*pdstack\.json is not JSON/);
  });

  test("exits 2 without --print", () => {
    assert.deepEqual(run(dir, emptyHome, []), { status: 2, out: "", err: "usage: node config.mjs --print\n" });
  });
});

test("loadForge takes the cwd and home as arguments", () => {
  assert.deepEqual(loadForge(repo("load", "https://git.example.com/o/r.git"), home("home-load", forgejo)), { type: "forgejo", host: "git.example.com", owner: "o", repo: "r" });
});

test("detectForge reads only the remote, never a forge key", () => {
  const cwd = repo("detect", "https://codeberg.org/o/r.git", { forge: { type: "github", host: "github.com" } });
  assert.deepEqual(detectForge(cwd), { type: "forgejo", host: "codeberg.org", owner: "o", repo: "r" });
});
