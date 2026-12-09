import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { lstatSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { pointerText, setPointer } from "./codex-sheet-pointer.mjs";

const script = join(import.meta.dirname, "codex-sheet-pointer.mjs");
const SHEET = "/home/u/.codex/pdstack-models.md";
const POINTER = pointerText(SHEET);
const key = (value) => `developer_instructions = ${JSON.stringify(value)}`;
const set = (text) => setPointer(text, SHEET);
const withoutKey = (text) => text.split("\n").filter((line) => !line.startsWith("developer_instructions = "));

const OLD_POINTER =
  "On Codex, the pdstack model sheet is ~/.codex/pdstack-models.md. Read it for every pdstack role. The @~/.claude/pdstack-models.md line in AGENTS.md is the Claude Code sheet; ignore it on Codex.";
const OPERATOR = `model = "gpt-6.2-sol"
${key(OLD_POINTER)}

[projects."/x"]
trust_level = "trusted"

[features]
codex_hooks = true

[tools]
update_plan = { enabled = true }

[hooks.state]

[hooks.state."a:b"]
trusted_hash = "sha256:0f3c"
`;
const ENDS_IN_EMPTY_TABLE = `[features]
codex_hooks = true

[hooks.state]
`;

const fixtures = {
  "the operator's config": OPERATOR,
  "a file ending in an empty table": ENDS_IN_EMPTY_TABLE,
  "an empty file": "",
  "top-level keys before tables": 'model = "gpt-6.2-sol"\napproval_policy = "on-request"\n\n[features]\nx = true\n',
  "a user's own instructions": 'developer_instructions = "Be terse."\n\n[features]\nx = true\n',
  "a multi-line basic value": 'developer_instructions = """\nBe terse.\n"""\n',
  "a multi-line literal value": "developer_instructions = '''\nC:\\no\\escape\n'''\n",
  "a CRLF file": 'model = "m"\r\n\r\n[features]\r\nx = 1\r\n',
  "a profile key": 'model = "m"\n\n[profiles.x]\ndeveloper_instructions = "profile text"\n',
};

describe("pointerText", () => {
  test("names the sheet and tells Codex to ignore the Claude Code include", () => {
    assert.equal(
      pointerText("/c/pdstack-models.md"),
      "On Codex, the pdstack model sheet is /c/pdstack-models.md. Read it for every pdstack role. A pdstack-models.md include in AGENTS.md, such as @~/.claude/pdstack-models.md, is the Claude Code sheet; ignore it on Codex.",
    );
  });
});

describe("setPointer with no top-level developer_instructions", () => {
  test("inserts the key after the last top-level key, before the first table", () => {
    const text = fixtures["top-level keys before tables"];
    assert.equal(set(text), `model = "gpt-6.2-sol"\napproval_policy = "on-request"\n${key(POINTER)}\n\n[features]\nx = true\n`);
    assert.deepEqual(withoutKey(set(text)), text.split("\n"));
  });

  test("inserts at the start of a file that ends in an empty table, not at its end", () => {
    const result = set(ENDS_IN_EMPTY_TABLE);
    assert.equal(result, `${key(POINTER)}\n${ENDS_IN_EMPTY_TABLE}`);
    assert.ok(result.endsWith("[hooks.state]\n"));
  });

  test("writes only the key to an empty file", () => assert.equal(set(""), `${key(POINTER)}\n`));

  test("inserts before a file of only comments", () => assert.equal(set("# my config\n"), `${key(POINTER)}\n# my config\n`));

  test("adds a newline after a last key with none", () => assert.equal(set('model = "m"'), `model = "m"\n${key(POINTER)}\n`));

  test("inserts above the comment block that heads the first table", () => {
    const text = 'model = "m"\n\n# Features below\n# more\n[features]\nx = 1\n';
    assert.equal(set(text), `model = "m"\n${key(POINTER)}\n\n# Features below\n# more\n[features]\nx = 1\n`);
  });

  test("does not take a [-leading line in a multi-line array or string for a table", () => {
    const text = 'notify = [\n  "a",\n["b"],\n]\nbanner = """\n[not a table]\n"""\nmodel = "m" # last\n\n[features]\n';
    assert.equal(set(text), text.replace('model = "m" # last\n', `model = "m" # last\n${key(POINTER)}\n`));
  });

  test("leaves a developer_instructions inside a table alone", () => {
    const text = fixtures["a profile key"];
    assert.equal(set(text), `model = "m"\n${key(POINTER)}\n\n[profiles.x]\ndeveloper_instructions = "profile text"\n`);
    const tableOnly = '[profiles.x]\ndeveloper_instructions = "profile text"\n';
    assert.equal(set(tableOnly), `${key(POINTER)}\n${tableOnly}`);
  });

  test("keeps CRLF line endings", () => {
    assert.equal(set(fixtures["a CRLF file"]), `model = "m"\r\n${key(POINTER)}\r\n\r\n[features]\r\nx = 1\r\n`);
  });
});

describe("setPointer with a top-level developer_instructions", () => {
  test("replaces the old pointer in the operator's config and keeps every other line", () => {
    const result = set(OPERATOR);
    assert.equal(result, OPERATOR.replace(key(OLD_POINTER), key(POINTER)));
    assert.deepEqual(withoutKey(result), withoutKey(OPERATOR));
    assert.equal(result.split("On Codex, the pdstack model sheet is").length, 2);
  });

  test("appends the pointer to the user's own instructions after a blank line", () => {
    assert.equal(set(fixtures["a user's own instructions"]), `${key(`Be terse.\n\n${POINTER}`)}\n\n[features]\nx = true\n`);
    assert.equal(set('developer_instructions = ""\n'), `${key(POINTER)}\n`);
  });

  test("keeps one pointer when the value holds several", () => {
    const text = `${key(`${OLD_POINTER}\nBe terse.\n${OLD_POINTER}`)}\n`;
    assert.equal(set(text), `${key(`${POINTER}\nBe terse.`)}\n`);
  });

  test("decodes a multi-line basic value and replaces its pointer line", () => {
    const text = `developer_instructions = """
Be\\tterse, \\"really\\". \\
    Joined.
${OLD_POINTER}
Keep this."""
[features]
`;
    assert.equal(set(text), `${key(`Be\tterse, "really". Joined.\n${POINTER}\nKeep this.`)}\n[features]\n`);
    assert.equal(set(fixtures["a multi-line basic value"]), `${key(`Be terse.\n\n\n${POINTER}`)}\n`);
  });

  test("decodes multi-line and single-line literal values without escapes", () => {
    assert.equal(set(fixtures["a multi-line literal value"]), `${key(`C:\\no\\escape\n\n\n${POINTER}`)}\n`);
    assert.equal(set("developer_instructions = 'C:\\x' # note\n"), `${key(`C:\\x\n\n${POINTER}`)} # note\n`);
  });

  test("escapes control characters in the written value", () => {
    assert.equal(set('developer_instructions = "a\\u0001\\u007F"\n'), `developer_instructions = "a\\u0001\\u007F\\n\\n${POINTER}"\n`);
  });

  test("keeps CRLF line endings around the replaced key", () => {
    assert.equal(set('developer_instructions = "x"\r\n[features]\r\n'), `${key(`x\n\n${POINTER}`)}\r\n[features]\r\n`);
  });

  test("takes a quoted key for the same key", () => {
    assert.equal(set('"developer_instructions" = "x"\n'), `${key(`x\n\n${POINTER}`)}\n`);
  });

  for (const [name, text] of [
    ["a number", "developer_instructions = 3\n"],
    ["an array", 'developer_instructions = ["a"]\n'],
    ["a table", "developer_instructions.x = 1\n"],
    ["an unterminated string", 'developer_instructions = "abc\n[features]\n'],
    ["an unterminated multi-line string", 'developer_instructions = """abc\n[features]\n'],
  ]) test(`throws for ${name}`, () => assert.throws(() => set(text), Error));
});

describe("setPointer reruns", () => {
  for (const [name, text] of Object.entries(fixtures)) {
    test(`return the same text for ${name}`, () => {
      const once = set(text);
      assert.equal(set(once), once);
    });
  }
});

describe("the CLI", () => {
  const home = mkdtempSync(join(tmpdir(), "pdstack-codex-pointer-"));
  after(() => rmSync(home, { recursive: true, force: true }));
  const config = join(home, "config.toml");
  const run = (args = [], env = {}) => {
    const r = spawnSync(process.execPath, [script, ...args], { env: { ...process.env, CODEX_HOME: home, ...env }, encoding: "utf8" });
    return { status: r.status, out: r.stdout.trim() };
  };
  const expected = (text) => setPointer(text, join(home, "pdstack-models.md"));

  test("points CODEX_HOME's config at its sheet, then leaves it unchanged", () => {
    writeFileSync(config, OPERATOR);
    assert.deepEqual(run(), { status: 0, out: `config.toml updated: ${config}` });
    assert.equal(readFileSync(config, "utf8"), expected(OPERATOR));
    assert.deepEqual(run(), { status: 0, out: `config.toml unchanged: ${config}` });
  });

  test("takes the codex home as an argument and creates an absent config", () => {
    rmSync(config, { force: true });
    assert.deepEqual(run([home], { CODEX_HOME: "" }), { status: 0, out: `config.toml updated: ${config}` });
    assert.equal(readFileSync(config, "utf8"), expected(""));
  });

  test("exits 1 without writing when the key is not a string", () => {
    writeFileSync(config, "developer_instructions = 3\n");
    const result = run();
    assert.equal(result.status, 1);
    assert.match(result.out, /^config\.toml not changed: /);
    assert.equal(readFileSync(config, "utf8"), "developer_instructions = 3\n");
  });

  test("writes through a symlinked config", { skip: process.platform === "win32" ? "needs file symlinks" : false }, () => {
    const target = join(home, "real.toml");
    writeFileSync(target, ENDS_IN_EMPTY_TABLE);
    rmSync(config, { force: true });
    symlinkSync(target, config);
    assert.equal(run().status, 0);
    assert.ok(lstatSync(config).isSymbolicLink());
    assert.equal(readFileSync(target, "utf8"), expected(ENDS_IN_EMPTY_TABLE));
  });
});
