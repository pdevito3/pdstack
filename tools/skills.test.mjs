import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { checkVersions, lintForgeProse, lintScriptPaths, lintSkills, parseFrontmatter } from "./lib/skills.mjs";

function repo(files) {
  const root = mkdtempSync(join(tmpdir(), "pdstack-lint-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

const skill = (name) => `---\nname: ${name}\ndescription: Does ${name}.\n---\nbody\n`;

test("parseFrontmatter reads keys and folded values", () => {
  assert.deepEqual(parseFrontmatter("---\nname: a\ndescription: >\n  long\n  text\n---\n"), { name: "a", description: "> long text" });
  assert.equal(parseFrontmatter("no frontmatter"), null);
});

test("lintSkills accepts valid skills and known references", () => {
  const root = repo({
    "plugins/pdstack/skills/deslop/SKILL.md": skill("deslop"),
    "plugins/pdstack/skills/pdmode/SKILL.md": `${skill("pdmode")}Call pdstack:deslop and pdstack:comment-sicko.\n`,
    "plugins/pdstack/agents/comment-sicko.md": "---\nname: comment-sicko\ndescription: c\n---\n",
  });
  assert.deepEqual(lintSkills(root), []);
});

test("lintSkills reports bad names, unknown references, and the old namespace", () => {
  const root = repo({
    "plugins/pdstack/skills/deslop/SKILL.md": skill("other"),
    "plugins/pdstack/skills/pdmode/SKILL.md": `${skill("pdmode")}Call pdstack:missing and pstack:deslop.\n`,
  });
  assert.deepEqual(lintSkills(root), [
    "plugins/pdstack/skills/deslop/SKILL.md: name other does not match folder deslop",
    "plugins/pdstack/skills/pdmode/SKILL.md: pdstack:missing names no skill or agent",
    "plugins/pdstack/skills/pdmode/SKILL.md: pstack:deslop uses the old namespace",
  ]);
});

test("checkVersions compares the three manifests", () => {
  const manifests = (a, b, c = a) =>
    repo({
      "plugins/pdstack/.claude-plugin/plugin.json": JSON.stringify({ version: a }),
      ".claude-plugin/marketplace.json": JSON.stringify({ plugins: [{ name: "pdstack", version: b }] }),
      "plugins/pdstack/.codex-plugin/plugin.json": JSON.stringify({ version: c }),
    });
  assert.deepEqual(checkVersions(manifests("0.1.0", "0.1.0")), []);
  assert.equal(checkVersions(manifests("0.1.0", "0.2.0")).length, 1);
  assert.deepEqual(checkVersions(manifests("0.1.0", "0.1.0", "0.2.0")), ["version mismatch: plugin.json 0.1.0, .codex-plugin/plugin.json 0.2.0"]);
});

test("lintSkills reports a user-only skill that is hidden", () => {
  const root = repo({ "plugins/pdstack/skills/a/SKILL.md": "---\nname: a\ndescription: d\ndisable-model-invocation: true\nuser-invocable: false\n---\n" });
  assert.deepEqual(lintSkills(root), ["plugins/pdstack/skills/a/SKILL.md: a skill that only the user can call must not be hidden"]);
});

const FORGE = "`forge` means `node <plugin>/scripts/forge/forge.mjs`.\n";

test("lintForgeProse fails on a forge CLI named in skill, playbook, and tracker prose", () => {
  const root = repo({
    "plugins/pdstack/skills/setup-pdstack/templates/issue-tracker-x.md": "Run `glab issue list`.\n",
    "plugins/pdstack/skills/a/SKILL.md": `${skill("a")}Run \`gh pr view 42\` first.\n`,
    "plugins/pdstack/skills/pdmode/playbooks/p.md": "Read it with `gh api user`, `glab mr view`, or origin pr view 4.\n",
    "plugins/pdstack/agents/r.md": "Use `gh` or gh/glab to read the discussion.\n",
    "docs/agents/issue-tracker.md": "Run gh issue list.\n",
    "adapters/x/crew.md": "Use the GitHub CLI (gh).\n",
  });
  assert.deepEqual(lintForgeProse(root).map((e) => e.split(";")[0]), [
    "plugins/pdstack/agents/r.md:1: names gh",
    "plugins/pdstack/skills/a/SKILL.md:6: names gh",
    "plugins/pdstack/skills/pdmode/playbooks/p.md:1: names gh",
    "plugins/pdstack/skills/pdmode/playbooks/p.md:1: names glab",
    "plugins/pdstack/skills/pdmode/playbooks/p.md:1: names origin pr",
    "plugins/pdstack/skills/setup-pdstack/templates/issue-tracker-x.md:1: names glab",
    "docs/agents/issue-tracker.md:1: names gh",
    "adapters/x/crew.md:1: names gh",
  ]);
});

test("lintForgeProse passes forge verbs with their definition, the forge's own docs, and words that contain gh", () => {
  const root = repo({
    "plugins/pdstack/skills/a/SKILL.md": `${skill("a")}${FORGE}Run \`forge pr view 42\`, high and thorough, then git push origin pr-branch.\n`,
    "plugins/pdstack/scripts/forge/README.md": "The adapter runs gh pr view.\n",
  });
  assert.deepEqual(lintForgeProse(root), []);
});

test("lintForgeProse fails on forge verbs with no definition of forge", () => {
  const root = repo({ "plugins/pdstack/skills/a/SKILL.md": `${skill("a")}Run \`forge pr checks 42\`.\n` });
  assert.deepEqual(lintForgeProse(root), ["plugins/pdstack/skills/a/SKILL.md: uses forge verbs but never says that forge means node <plugin>/scripts/forge/forge.mjs"]);
});

test("lintScriptPaths fails on a plugin script run by a relative path, in prose or a fence, and passes a named folder", () => {
  const root = repo({
    "plugins/pdstack/skills/pdmode/scripts/x.mjs": "",
    "plugins/pdstack/scripts/y.mjs": "",
    "plugins/pdstack/scripts/z.mjs": "",
    "plugins/pdstack/scripts/forge/forge.mjs": "",
    "plugins/pdstack/skills/pdmode/playbooks/p.md": "Run `node skills/pdmode/scripts/x.mjs 7` in the repository.\n```sh\nnode \"scripts/y.mjs\"\n```\nRun `node ./scripts/z.mjs` or `node plugins/pdstack/scripts/forge/forge.mjs pr view 1`.\n",
    "plugins/pdstack/skills/a/SKILL.md": `${skill("a")}Run \`node <this skill's folder>/scripts/x.mjs\`, \`node dist/cli.js\`, \`node 22\`, or \`node --test\`.\n`,
    ".agents/skills/b/SKILL.md": `${skill("b")}Run \`node scripts/lint.mjs\` from the repository root.\n`,
  });
  const fix = "is relative to no folder; name it, as in node <this skill's folder>/scripts/<script>";
  assert.deepEqual(lintScriptPaths(root), [
    `plugins/pdstack/skills/pdmode/playbooks/p.md:1: skills/pdmode/scripts/x.mjs ${fix}`,
    `plugins/pdstack/skills/pdmode/playbooks/p.md:3: scripts/y.mjs ${fix}`,
    `plugins/pdstack/skills/pdmode/playbooks/p.md:5: ./scripts/z.mjs ${fix}`,
    `plugins/pdstack/skills/pdmode/playbooks/p.md:5: plugins/pdstack/scripts/forge/forge.mjs ${fix}`,
  ]);
});

test("lintScriptPaths fails on a run plugin script with no node, after a node flag, or under ../", () => {
  const root = repo({
    "plugins/pdstack/skills/r/scripts/find.mjs": "",
    "plugins/pdstack/skills/r/scripts/tool": "",
    "plugins/pdstack/skills/r/playbooks/p.md": "Run `node scripts/find.mjs` from the playbook.\n",
    "plugins/pdstack/skills/r/SKILL.md": `${skill("r")}Run the finder at \`skills/r/scripts/find.mjs\` with a fragment.\n`
      + "Run `node --test --test-reporter=spec skills/r/scripts/find.mjs` first.\n"
      + "Then run `node ../r/scripts/find.mjs` here.\n"
      + "```sh\nscripts/tool --once && ./scripts/find.mjs\n```\n",
  });
  const fix = "is relative to no folder; name it, as in node <this skill's folder>/scripts/<script>";
  assert.deepEqual(lintScriptPaths(root), [
    `plugins/pdstack/skills/r/SKILL.md:6: skills/r/scripts/find.mjs ${fix}`,
    `plugins/pdstack/skills/r/SKILL.md:7: skills/r/scripts/find.mjs ${fix}`,
    `plugins/pdstack/skills/r/SKILL.md:8: ../r/scripts/find.mjs ${fix}`,
    `plugins/pdstack/skills/r/SKILL.md:10: scripts/tool ${fix}`,
    `plugins/pdstack/skills/r/SKILL.md:10: ./scripts/find.mjs ${fix}`,
    `plugins/pdstack/skills/r/playbooks/p.md:1: scripts/find.mjs ${fix}`,
  ]);
});

test("lintScriptPaths passes a user's own repository command, a file it only names, and a script a sentence describes", () => {
  const root = repo({
    "plugins/pdstack/scripts/run.mjs": "",
    "plugins/pdstack/hooks/hooks.json": "",
    "plugins/pdstack/skills/u/SKILL.md": `${skill("u")}Run \`node scripts/build.mjs\` and \`scripts/deploy.sh\` from the user's repository.\n`
      + "Codex runs `hooks/hooks.json` unchanged. `scripts/run.mjs` runs each family.\n"
      + "```sh\nnode scripts/build.mjs\n```\n",
  });
  assert.deepEqual(lintScriptPaths(root), []);
});
