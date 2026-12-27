import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { describe, test } from "node:test";

import { reminder, toolCallFailed } from "./after-merge.mjs";
import { REMINDER, shouldRemind } from "./route-follow-up.mjs";
import { heldItems, shouldStart, summaryLine } from "./sweep-merged.mjs";

const fixtures = (name) => JSON.parse(readFileSync(join(import.meta.dirname, name), "utf8"));
const codex = fixtures("codex-fixtures.json");
const claudeCode = fixtures("claude-fixtures.json");

const hook = (file, event) =>
  spawnSync(process.execPath, [join(import.meta.dirname, file)], { input: JSON.stringify(event), encoding: "utf8" });
const bash = (command) => ({ tool_name: "Bash", tool_input: { command } });

describe("after-merge", () => {
  test("names the cleanup script and the PR after a merge command", () => {
    const text = reminder(bash("gh pr merge 58 --repo o/r --squash --match-head-commit abc"));
    assert.match(text, /post-merge-cleanup\.mjs" 58`/);
    assert.match(reminder(bash("cd x && gh pr merge 3")), /post-merge-cleanup\.mjs" 3`/);
    assert.match(reminder(bash("gh pr merge --squash")), /post-merge-cleanup\.mjs" <pr>`/);
    assert.match(reminder(bash("gh pr merge --squash 123 && git pull")), /post-merge-cleanup\.mjs" 123`/);
  });

  const prNamed = (command) => {
    const text = reminder(bash(command));
    return text && /post-merge-cleanup\.mjs" (\S+)`/.exec(text)[1];
  };

  const runsMerge = [
    ["gh pr merge 58 --squash", "58"],
    ["gh pr merge --repo o/r 58 --squash", "58"],
    ["cd x && gh pr merge 58", "58"],
    ["git fetch; gh pr merge 58 && git pull", "58"],
    ["false || gh pr merge 58", "58"],
    ["GH_TOKEN=t GH_REPO=o/r gh pr merge 58", "58"],
    ["gh pr merge 58 2>&1 | tail -1", "58"],
    ["gh pr merge --squash 2>/dev/null", "<pr>"],
    ["gh pr merge --auto --squash\ngh pr view 58", "<pr>"],
    ["if gh pr merge 58; then echo ok; fi", "58"],
    ["(cd x && gh pr merge 58)", "58"],
    ['gh pr merge 58 --body "squash it"', "58"],
    ["env GH_REPO=o/r gh pr merge 58", "58"],
    ["nohup gh pr merge 58 &", "58"],
    ["command gh pr merge 58", "58"],
    ["x=$(gh pr merge 58)", "58"],
    ['out="$(gh pr merge 58 --squash 2>&1)"; echo "$out"', "58"],
    ['echo "merged: $(gh pr merge 58 --body "ok")"', "58"],
  ];

  const onlyMentionsMerge = [
    "echo gh pr merge 58",
    'echo "gh pr merge 58"',
    "echo 'run gh pr merge 58 next'",
    'gh pr comment 58 --body "after review, gh pr merge 58 --squash"',
    "grep -rn 'gh pr merge' plugins",
    "grep -rn gh pr merge plugins",
    "# gh pr merge 58\nls",
    "ls # then gh pr merge 58",
    "cat > notes.md <<'EOF'\ngh pr merge 58\nEOF",
    "cat <<EOF > notes.md\n  gh pr merge 58\nEOF\necho done",
    "gh pr view 58",
    "gh pr merged 58",
    'printf "%s\\n" "x; gh pr merge 58"',
    "echo x\\; gh pr merge 58",
    'echo "$(echo gh pr merge 58)"',
    'echo "on $(date) run gh pr merge 58"',
  ];

  test("names the PR when the command runs gh pr merge", () => {
    for (const [command, pr] of runsMerge) assert.equal(prNamed(command), pr, command);
  });

  test("stays quiet when gh pr merge is only text inside another command", () => {
    for (const command of onlyMentionsMerge) assert.equal(prNamed(command), null, command);
  });

  test("stays quiet for other commands", () => {
    assert.equal(reminder(bash("gh pr view 58")), null);
    assert.equal(reminder(bash("git merge --ff-only origin/main")), null);
    assert.equal(reminder(bash("echo ghpr merge")), null);
    assert.equal(reminder(bash("origin pr merge 3")), null);
    assert.equal(reminder({ tool_name: "Read", tool_input: { file_path: "gh pr merge" } }), null);
  });

  test("names the PR after a forge pr merge or forge pr auto", () => {
    const pr = (command, response) => {
      const text = reminder({ ...bash(command), tool_response: response });
      return text && /post-merge-cleanup\.mjs" (\S+)`/.exec(text)[1];
    };
    assert.equal(pr("forge pr merge 58 --squash --head abc"), "58");
    assert.equal(pr('node "/p/scripts/forge/forge.mjs" pr merge 58 --squash --head abc'), "58");
    assert.equal(pr("node plugins/pdstack/scripts/forge/forge pr auto 58 --squash --head abc"), "58");
    assert.equal(pr("cd x && forge pr merge 58", { stdout: "merge:\n  number: 58\n  status: merged\n", stderr: "" }), "58");
    assert.equal(pr("forge pr merge 58", "merge:\n  status: merged\n"), "58");
  });

  test("still reminds when another command in the same call printed a forge error", () => {
    const notFound = "merge:\n  status: merged\nerror: #99 does not exist in this repository\ncode: NOT_FOUND\n";
    assert.match(reminder({ ...bash("forge pr merge 58 --squash --head abc; forge pr view 99"), tool_response: notFound }), /post-merge-cleanup\.mjs" 58`/);
  });

  test("stays quiet after a help request or a merge forge refused", () => {
    assert.equal(reminder(bash("gh pr merge --help")), null);
    assert.equal(reminder(bash("forge pr merge -h")), null);
    assert.equal(reminder(bash("node forge.mjs pr merge 58 --help")), null);
    const refused = "error: the PR head is no longer the SHA you passed with --head, so the forge refused the merge\ncode: HEAD_MOVED\nhelp[1]:\n  forge pr view 58\n";
    assert.equal(reminder({ ...bash("forge pr merge 58 --squash --head abc"), tool_response: { stdout: refused, stderr: "" } }), null);
    assert.equal(reminder({ ...bash("forge pr merge 58 --squash --head abc"), tool_response: refused }), null);
    assert.equal(reminder({ ...bash("forge pr merge 58 --squash --head abc --json"), tool_response: { stdout: '{\n  "error": "the head moved",\n  "code": "HEAD_MOVED",\n  "help": []\n}', stderr: "" } }), null);
    assert.equal(reminder(bash("forge pr view 58")), null);
    assert.equal(reminder(bash("echo forge pr merge 58")), null);
    assert.equal(reminder(bash("node other.mjs pr merge 58")), null);
  });

  test("prints PostToolUse context that points at a script that exists", () => {
    const result = hook("after-merge.mjs", bash("gh pr merge 58"));
    assert.equal(result.status, 0, result.stderr);
    const output = JSON.parse(result.stdout).hookSpecificOutput;
    assert.equal(output.hookEventName, "PostToolUse");
    const script = /`node "([^"]+)" 58`/.exec(output.additionalContext)[1];
    assert.ok(readFileSync(script, "utf8").includes("post-merge"), script);
    assert.equal(hook("after-merge.mjs", bash("ls")).stdout, "");
  });

  test("names the PR from a Codex PostToolUse payload", () => {
    const result = hook("after-merge.mjs", codex.postToolUse);
    assert.equal(result.status, 0, result.stderr);
    assert.match(JSON.parse(result.stdout).hookSpecificOutput.additionalContext, /post-merge-cleanup\.mjs" 58`/);
  });

  describe("on a Codex rollout", () => {
    const { mergeCompleted, mergeFailed } = codex.rollout;
    const jsonl = (...records) => records.map((record) => `${JSON.stringify(record)}\n`).join("");

    test("finds the tool call's exit code in the rollout", () => {
      const both = jsonl(mergeCompleted, mergeFailed);
      assert.equal(toolCallFailed(codex.postToolUse, both), false);
      assert.equal(toolCallFailed(codex.postToolUseFailed, both), true);
      assert.equal(toolCallFailed(codex.postToolUseFailed, jsonl(mergeCompleted)), false);
      assert.equal(toolCallFailed(codex.postToolUseFailed, `${jsonl(mergeCompleted)}{"truncated`), false);
      assert.equal(toolCallFailed(bash("gh pr merge 59"), jsonl(mergeFailed)), false);
    });

    const runHook = (event, ...records) => {
      const dir = mkdtempSync(join(tmpdir(), "after-merge-codex-"));
      try {
        const transcript = join(dir, basename(event.transcript_path));
        writeFileSync(transcript, jsonl(...records));
        const result = hook("after-merge.mjs", { ...event, transcript_path: transcript });
        assert.equal(result.status, 0, result.stderr);
        return result.stdout;
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };

    test("reminds after a merge that exited 0", () => {
      assert.match(runHook(codex.postToolUse, mergeCompleted), /post-merge-cleanup\.mjs\\" 58`/);
    });

    test("stays quiet after a merge that failed", () => {
      assert.equal(runHook(codex.postToolUseFailed, mergeCompleted, mergeFailed), "");
    });
  });
});

describe("route-follow-up", () => {
  const loaded = JSON.stringify({ type: "user", isMeta: true, message: { content: [{ type: "text", text: "Base directory for this skill: /home/u/pdstack/plugins/pdstack/skills/pdmode\n\n# Poteto mode" }] } });
  const otherSkill = JSON.stringify({ type: "user", isMeta: true, message: { content: [{ type: "text", text: "Base directory for this skill: /home/u/pdstack/plugins/pdstack/skills/pdstack-help\n\n# Help" }] } });
  const windows = JSON.stringify({ type: "user", isMeta: true, message: { content: [{ type: "text", text: "Base directory for this skill: C:\\u\\pdstack\\plugins\\pdstack\\skills\\pdmode\n\n# Poteto mode" }] } });

  const claude = (prompt) => ({ prompt, transcript_path: "/home/u/.claude/projects/-home-u-repo/5c1485cc-4b04-4647-b85c-db4767769f36.jsonl" });
  const onCodex = (prompt) => ({ ...codex.userPromptSubmit, prompt });

  test("reminds only in a session that loaded the pdmode skill", () => {
    assert.equal(shouldRemind(claude("now merge it"), loaded), true);
    assert.equal(shouldRemind(claude("now merge it"), windows), true);
    assert.equal(shouldRemind(claude("now merge it"), otherSkill), false);
    assert.equal(shouldRemind(claude("now merge it"), ""), false);
  });

  test("leaves a slash command to its own skill", () => {
    assert.equal(shouldRemind(claude("/ketchup"), loaded), false);
    assert.equal(shouldRemind(onCodex("/ketchup"), loaded), false);
  });

  test("leaves a $skill mention to its own skill on Codex only", () => {
    assert.equal(shouldRemind(onCodex("$pdstack:ketchup"), loaded), false);
    assert.equal(shouldRemind(onCodex("$5 is too much, cut it"), loaded), true);
    assert.equal(shouldRemind(onCodex("$HOME is wrong in the script"), loaded), true);
    assert.equal(shouldRemind(claude("$ref breaks the schema"), loaded), true);
    assert.equal(shouldRemind(claude("$pdstack:ketchup"), loaded), true);
  });

  test("prints the reminder as plain context from the transcript on disk", () => {
    const dir = mkdtempSync(join(tmpdir(), "route-follow-up-"));
    try {
      const transcript = join(dir, "s.jsonl");
      writeFileSync(transcript, `${loaded}\n`);
      const result = hook("route-follow-up.mjs", { prompt: "clean up the old worktrees", transcript_path: transcript });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout.trim(), REMINDER);
      const dollar = hook("route-follow-up.mjs", { prompt: "$ref breaks the schema", transcript_path: transcript });
      assert.equal(dollar.stdout.trim(), REMINDER);
      const missing = hook("route-follow-up.mjs", { prompt: "hi", transcript_path: join(dir, "none.jsonl") });
      assert.equal(missing.status, 0, missing.stderr);
      assert.equal(missing.stdout, "");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  describe("on a Codex rollout", () => {
    const { sessionMeta, skillList, mention, read } = codex.rollout;
    const runPrompt = (prompt, ...records) => {
      const dir = mkdtempSync(join(tmpdir(), "route-follow-up-codex-"));
      try {
        const transcript = join(dir, basename(codex.userPromptSubmit.transcript_path));
        writeFileSync(transcript, `${records.map((record) => JSON.stringify(record)).join("\n")}\n`);
        const result = hook("route-follow-up.mjs", { ...codex.userPromptSubmit, prompt, transcript_path: transcript });
        assert.equal(result.status, 0, result.stderr);
        return result.stdout.trim();
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };
    const run = (...records) => runPrompt(codex.userPromptSubmit.prompt, ...records);

    test("reminds after a $pdstack:pdmode mention", () => {
      assert.equal(run(sessionMeta, skillList, mention), REMINDER);
    });

    test("stays quiet for a $pdstack:pdmode mention in the new prompt", () => {
      assert.equal(runPrompt("$pdstack:pdmode fix the failing test", sessionMeta, skillList, mention), "");
    });

    test("reminds after the model read pdmode's SKILL.md", () => {
      assert.equal(run(sessionMeta, skillList, read), REMINDER);
    });

    test("stays quiet when the session only lists the skill", () => {
      assert.equal(run(sessionMeta, skillList), "");
      const root = /`r2` = `([^`]+)`/.exec(skillList.payload.content[0].text)[1];
      const fullPaths = structuredClone(skillList);
      fullPaths.payload.content[0].text = fullPaths.payload.content[0].text.replaceAll("(file: r2/", `(file: ${root}/`);
      assert.match(fullPaths.payload.content[0].text, /skills\/pdmode\/SKILL\.md/);
      assert.equal(run(sessionMeta, fullPaths), "");
    });

    test("reminds for a Windows path", () => {
      const windows = structuredClone(read);
      windows.payload.item.parsed_cmd[0].path = "C:\\u\\.codex\\skills\\pdmode\\SKILL.md";
      assert.equal(run(sessionMeta, skillList, windows), REMINDER);
    });
  });
});

describe("codex-mapping", () => {
  const run = (hookEvent, event) => {
    const { command } = fixtures("hooks.json").hooks[hookEvent][0].hooks[0];
    const pluginRoot = resolve(import.meta.dirname, "..");
    const result = spawnSync(command.replaceAll("${CLAUDE_PLUGIN_ROOT}", pluginRoot), { shell: true, input: JSON.stringify(event), encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  const mappingIn = (stdout) => readFileSync(/mapping at (.+codex-tools\.md), including/.exec(stdout)[1], "utf8");

  test("points a Codex session at the Codex mapping by absolute path", () => {
    for (const source of ["startup", "resume", "clear", "compact", "fork"]) {
      assert.match(mappingIn(run("SessionStart", { ...codex.sessionStart, source })), /^# Codex/m);
    }
  });

  test("points a Codex subagent at the Codex mapping", () => {
    const stdout = run("SubagentStart", codex.subagentStart);
    assert.match(stdout, /\(SubagentStart\)/);
    assert.match(mappingIn(stdout), /^# Codex/m);
  });

  test("stays quiet on Claude Code", () => {
    assert.equal(run("SessionStart", claudeCode.sessionStart), "");
    assert.equal(run("SubagentStart", claudeCode.subagentStart), "");
  });
});

describe("sweep-merged", () => {
  const now = Date.parse("2026-12-27T12:00:00Z");
  const minutes = (n) => now - n * 60_000;

  test("starts a sweep unless one ran in the last hour or a live lock says one is running", () => {
    assert.equal(shouldStart({ now, logMtime: null, lockMtime: null }), true);
    assert.equal(shouldStart({ now, logMtime: minutes(61), lockMtime: null }), true);
    assert.equal(shouldStart({ now, logMtime: minutes(59), lockMtime: null }), false);
    assert.equal(shouldStart({ now, logMtime: minutes(61), lockMtime: minutes(5) }), false);
    assert.equal(shouldStart({ now, logMtime: minutes(90), lockMtime: minutes(31) }), true, "a stale lock does not stop a sweep");
  });

  const report = (pr, actions, held = []) => ({ pr, done: actions.map((action) => ({ action })), held });

  test("summarizes the cleaned branches and each distinct hold in one line", () => {
    const trunk = { target: "/repo", reason: "trunk checkout has uncommitted changes: a.txt" };
    assert.equal(summaryLine({ reports: [
      report(1, ["remove-worktree", "delete-local-branch", "update-trunk"]),
      report(2, ["delete-local-branch"], [trunk]),
      report(3, [], [{ target: "/wt/x", reason: "worktree has uncommitted work: todo.md" }, trunk]),
    ] }), "pdstack cleaned 2 merged branches; held 2: /repo: trunk checkout has uncommitted changes: a.txt; /wt/x: worktree has uncommitted work: todo.md");
    assert.equal(summaryLine({ reports: [report(1, ["delete-local-branch"])] }), "pdstack cleaned 1 merged branch");
  });

  test("says nothing when the sweep cleaned and held nothing", () => {
    assert.equal(summaryLine({ reports: [] }), null);
    assert.equal(summaryLine({ reports: [report(1, ["update-trunk"])] }), null);
  });

  test("leaves out a held item that the last shown result listed", () => {
    const dirty = { target: "/wt/x", reason: "worktree has uncommitted work: todo.md" };
    const locked = { target: "/wt/y", reason: "worktree is locked: agent" };
    const last = { reports: [report(1, [], [dirty])] };
    assert.equal(summaryLine({ reports: [report(1, [], [dirty])] }, heldItems(last)), null);
    assert.equal(summaryLine({ reports: [report(1, [], [dirty, locked])] }, heldItems(last)), "pdstack cleaned 0 merged branches; held 1: /wt/y: worktree is locked: agent");
  });

  describe("as a SessionStart hook", { skip: process.platform === "win32" }, () => {
    const start = (cwd) => hook("sweep-merged.mjs", { ...claudeCode.sessionStart, cwd });
    const inRepo = async (run) => {
      const dir = realpathSync(mkdtempSync(join(tmpdir(), "sweep-merged-")));
      try {
        execFileSync("git", ["init", "--quiet", dir]);
        await run(dir, join(dir, ".git", "pdstack"));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };

    test("prints a new result once, does not repeat a held item, and starts no sweep within the hour", () =>
      inRepo((dir, state) => {
        mkdirSync(state);
        writeFileSync(join(state, "sweep.log"), "");
        const held = { target: "/wt/x", reason: "worktree is locked: agent" };
        const save = (at, reports) => writeFileSync(join(state, "sweep.json"), JSON.stringify({ at, reports, checked: [] }));
        save("2026-12-27T11:00:00.000Z", [report(7, ["delete-local-branch"], [held])]);
        const first = start(dir);
        assert.equal(first.status, 0, first.stderr);
        assert.equal(first.stdout, "pdstack cleaned 1 merged branch; held 1: /wt/x: worktree is locked: agent\n");
        assert.equal(start(dir).stdout, "", "a shown result stays quiet");
        save("2026-12-27T12:00:00.000Z", [report(8, [], [held])]);
        assert.equal(start(dir).stdout, "", "a held item already shown stays quiet");
        assert.ok(!existsSync(join(state, "sweep.lock")), "no sweep started");
      }));

    test("starts a detached sweep that logs under the git common dir and releases its lock", { timeout: 20_000 }, () =>
      inRepo(async (dir, state) => {
        const result = start(dir);
        assert.equal(result.status, 0, result.stderr);
        assert.equal(result.stdout, "");
        const pause = () => new Promise((done) => setTimeout(done, 100));
        while (!readFileSync(join(state, "sweep.log"), "utf8").includes("post-merge-cleanup:")) await pause();
        while (existsSync(join(state, "sweep.lock"))) await pause();
      }));

    test("starts a sweep after a result of the wrong shape", { timeout: 20_000 }, () =>
      inRepo(async (dir, state) => {
        mkdirSync(state);
        writeFileSync(join(state, "sweep.json"), JSON.stringify({ at: "2026-12-27T11:00:00.000Z", checked: [] }));
        const result = start(dir);
        assert.equal(result.status, 0, result.stderr);
        assert.equal(result.stdout, "");
        assert.ok(existsSync(join(state, "sweep.log")), "sweep started");
        while (existsSync(join(state, "sweep.lock"))) await new Promise((done) => setTimeout(done, 100));
      }));

    test("prints nothing and exits 0 outside a git repository or on a broken result", async () => {
      const dir = mkdtempSync(join(tmpdir(), "sweep-merged-"));
      try {
        const outside = start(dir);
        assert.equal(outside.status, 0, outside.stderr);
        assert.equal(outside.stdout + outside.stderr, "");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
      await inRepo((dir, state) => {
        mkdirSync(state);
        writeFileSync(join(state, "sweep.log"), "");
        writeFileSync(join(state, "sweep.json"), "{");
        const broken = start(dir);
        assert.equal(broken.status, 0, broken.stderr);
        assert.equal(broken.stdout + broken.stderr, "");
      });
    });
  });
});

describe("stdin", () => {
  const slowHook = (file, event) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [join(import.meta.dirname, file)]);
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => (stdout += chunk));
      child.stderr.on("data", (chunk) => (stderr += chunk));
      child.on("close", (status) => resolve({ status, stdout, stderr }));
      const payload = JSON.stringify(event);
      child.stdin.write(payload.slice(0, 10));
      setTimeout(() => child.stdin.end(payload.slice(10)), 300);
    });

  test("after-merge reads a payload that arrives in two writes", { timeout: 5000 }, async () => {
    const result = await slowHook("after-merge.mjs", bash("gh pr merge 58"));
    assert.equal(result.status, 0, result.stderr);
    assert.match(JSON.parse(result.stdout).hookSpecificOutput.additionalContext, /post-merge-cleanup\.mjs" 58`/);
  });

  test("codex-mapping reads a payload that arrives in two writes", { timeout: 5000 }, async () => {
    const result = await slowHook("codex-mapping.mjs", codex.sessionStart);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /codex-tools\.md/);
  });

  test("route-follow-up reads a payload that arrives in two writes", { timeout: 5000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), "route-follow-up-"));
    try {
      const transcript = join(dir, "s.jsonl");
      writeFileSync(transcript, `${JSON.stringify({ message: { content: [{ type: "text", text: "Base directory for this skill: /u/skills/pdmode\n" }] } })}\n`);
      const result = await slowHook("route-follow-up.mjs", { prompt: "merge it", transcript_path: transcript });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout.trim(), REMINDER);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
