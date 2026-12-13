import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, test } from "node:test";

const cli = join(import.meta.dirname, "codex-session-effort.mjs");
const symlinks = { skip: process.platform === "win32" ? "needs file symlinks" : false };
const made = [];
afterEach(() => { for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const row = (type, payload) => JSON.stringify({ type, payload }) + "\n";
const meta = (id = "current") => row("session_meta", { id });
const start = (turn_id) => row("event_msg", { type: "task_started", turn_id });
const context = (turn_id, effort, model = "model-name-is-not-an-effort") => row("turn_context", { turn_id, effort, model });
const complete = (turn_id) => row("event_msg", { type: "task_complete", turn_id });

function fixture() {
  const home = mkdtempSync(join(tmpdir(), "pstack-codex-effort-"));
  made.push(home);
  const sessions = join(home, "sessions/2026/10/30");
  mkdirSync(sessions, { recursive: true });
  const file = (id = "current", directory = sessions) => join(directory, `rollout-2026-10-30-${id}.jsonl`);
  const write = (text, id = "current") => writeFileSync(file(id), text);
  const run = (env = {}) => {
    const result = spawnSync(process.execPath, [cli], { env: { ...process.env, CODEX_HOME: home, CODEX_THREAD_ID: "current", ...env }, encoding: "utf8" });
    assert.equal(result.stderr, "");
    return { status: result.status, value: JSON.parse(result.stdout) };
  };
  const cache = (models) => writeFileSync(join(home, "models_cache.json"), typeof models === "string" ? models : JSON.stringify({ fetched_at: "2026-12-01T00:00:00Z", models }));
  return { home, sessions, file, write, run, cache };
}

function unavailable(result) {
  assert.equal(result.status, 1);
  assert.equal(result.value.effort, null);
}

function selectRollout(home, path, id = "current") {
  const db = new DatabaseSync(join(home, "state_5.sqlite"));
  try {
    db.exec("CREATE TABLE IF NOT EXISTS threads (id TEXT PRIMARY KEY, rollout_path TEXT NOT NULL, reasoning_effort TEXT DEFAULT 'low')");
    db.prepare("INSERT OR REPLACE INTO threads (id, rollout_path) VALUES (?, ?)").run(id, path);
  } finally {
    db.close();
  }
}

for (const retired of [start("old"), start("old") + context("old", "high")]) {
  test(`reads the indexed replacement after revert when the retired log has ${retired.includes("turn_context") ? "a stale effort" : "no effort"}`, () => {
    const { home, file, write, run } = fixture();
    write(meta() + retired);
    const replacement = file("current_new-rollout");
    writeFileSync(replacement, meta() + start("new") + context("new", "max"));
    selectRollout(home, replacement);
    assert.deepEqual(run(), { status: 0, value: { effort: "max" } });
  });
}

test("does not guess which retained rollout is current without an index", () => {
  const { file, write, run } = fixture();
  write(meta() + start("old") + context("old", "high"));
  writeFileSync(file("current_new-rollout"), meta() + start("new") + context("new", "max"));
  unavailable(run());
});

test("follows a changed index on the next call even when the original log is absent", () => {
  const { home, file, run } = fixture();
  const first = file("current_first-rollout");
  const second = file("current_second-rollout");
  writeFileSync(first, meta() + start("first") + context("first", "high"));
  writeFileSync(second, meta() + start("second") + context("second", "max"));
  selectRollout(home, second);
  assert.deepEqual(run().value, { effort: "max" });
  selectRollout(home, first);
  assert.deepEqual(run().value, { effort: "high" });
});

test("falls back to a unique legacy log when the index has only another thread", () => {
  const { home, file, write, run } = fixture();
  write(meta() + start("new") + context("new", "max"));
  write(meta("other") + start("other") + context("other", "low"), "other");
  selectRollout(home, file("other"), "other");
  assert.deepEqual(run().value, { effort: "max" });
});

for (const [name, text] of [
  ["a missing file", null],
  ["another thread", meta("other") + start("new") + context("new", "max")],
  ["a completed turn", meta() + start("new") + context("new", "max") + complete("new")],
  ["a turn without context", meta() + start("new")],
]) test(`does not use a retired log or a saved effort when the index selects ${name}`, () => {
  const { home, file, write, run } = fixture();
  write(meta() + start("old") + context("old", "high"));
  const replacement = file("current_new-rollout");
  if (text !== null) writeFileSync(replacement, text);
  selectRollout(home, replacement);
  unavailable(run());
});

test("does not use a retired log when the current rollout is compressed", () => {
  const { home, file, write, run } = fixture();
  write(meta() + start("old") + context("old", "high"));
  const replacement = file("current_new-rollout") + ".zst";
  writeFileSync(replacement, "compressed rollout fixture");
  unavailable(run());
  selectRollout(home, replacement);
  unavailable(run());
});

test("does not fall back when the state database is corrupt, unsupported, or ambiguous", () => {
  const { home, file, write, run } = fixture();
  write(meta() + start("old") + context("old", "high"));
  const path = join(home, "state_5.sqlite");
  writeFileSync(path, "not a SQLite database");
  unavailable(run());
  rmSync(path);
  new DatabaseSync(path).close();
  unavailable(run());
  selectRollout(home, file());
  writeFileSync(join(home, "state_6.sqlite"), readFileSync(path));
  unavailable(run());
});

test("falls back without node:sqlite only when no replacement exists", () => {
  const { home, file, write, run } = fixture();
  write(meta() + start("new") + context("new", "max"));
  const env = { NODE_OPTIONS: "--no-experimental-sqlite" };
  assert.deepEqual(run(env), { status: 0, value: { effort: "max" } });
  selectRollout(home, file());
  assert.deepEqual(run(env), { status: 0, value: { effort: "max" } });
  writeFileSync(file("current_new-rollout"), meta() + start("newer") + context("newer", "high"));
  unavailable(run(env));
});

test("reads a current path from WAL without changing the database or its journal", () => {
  const { home, file, run } = fixture();
  const replacement = file("current_new-rollout");
  writeFileSync(replacement, meta() + start("new") + context("new", "max"));
  const path = join(home, "state_5.sqlite");
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT)");
    db.prepare("INSERT INTO threads VALUES (?, ?)").run("current", replacement);
    const before = [readFileSync(path), readFileSync(path + "-wal")];
    assert.deepEqual(run().value, { effort: "max" });
    assert.deepEqual([readFileSync(path), readFileSync(path + "-wal")], before);
  } finally {
    db.close();
  }
});

test("reads the active turn from the exact thread, ignoring newer unrelated logs and message text", () => {
  const { write, run } = fixture();
  write(meta() + start("first") + context("first", "max") + complete("first") + start("second") +
    context("second", "high") + row("response_item", { text: 'private secret {\"effort\":\"low\"}' }));
  write(meta("other") + start("newer") + context("newer", "low"), "other");
  assert.deepEqual(run(), { status: 0, value: { effort: "high" } });
});

test("rereads a changed effort on the next turn instead of caching it", () => {
  const { write, run } = fixture();
  const first = meta() + start("first") + context("first", "max");
  write(first);
  assert.deepEqual(run().value, { effort: "max" });
  write(first + complete("first") + start("second") + context("second", "medium"));
  assert.deepEqual(run().value, { effort: "medium" });
});

for (const [name, text] of [
  ["a completed turn", meta() + start("old") + context("old", "max") + complete("old")],
  ["a new turn without context", meta() + start("old") + context("old", "max") + start("new")],
  ["context from another turn", meta() + start("new") + context("old", "max")],
  ["a different thread", meta("other") + start("new") + context("new", "max")],
  ["no start event", meta() + context("new", "max")],
  ["an unknown effort", meta() + start("new") + context("new", "guess")],
  ["a partial trailing record", meta() + start("new") + context("new", "max") + '{"type":"event_msg"'],
]) test(`does not infer effort from ${name}`, () => {
  const { write, run } = fixture();
  write(text);
  const result = run();
  unavailable(result);
  assert.ok(!JSON.stringify(result.value).includes("secret"));
});

const listed = [{ slug: "gpt-6.2-sol", default_reasoning_level: "low" }, { slug: "gpt-6-sol", default_reasoning_level: "medium" }];

for (const [name, effort] of [["has no effort key", undefined], ["has a null effort", null]]) {
  test(`uses the model's default level when the active turn context ${name}`, () => {
    const { write, run, cache } = fixture();
    write(meta() + start("new") + context("new", effort, "gpt-6.2-sol"));
    cache(listed);
    assert.deepEqual(run(), { status: 0, value: { effort: "low", source: "model default" } });
  });
}

test("prefers the turn's explicit effort over the model's default level", () => {
  const { write, run, cache } = fixture();
  write(meta() + start("new") + context("new", "max", "gpt-6.2-sol"));
  cache(listed);
  assert.deepEqual(run(), { status: 0, value: { effort: "max" } });
});

const noEffort = meta() + start("new") + context("new", undefined, "gpt-6.2-sol");
for (const [name, text, models] of [
  ["no model cache", noEffort, undefined],
  ["a model the cache does not list", meta() + start("new") + context("new", null, "gpt-unlisted"), listed],
  ["an invalid model cache", noEffort, "{not json"],
  ["a model cache with no model list", noEffort, "{}"],
  ["a default that is not a known level", noEffort, [{ slug: "gpt-6.2-sol", default_reasoning_level: "guess" }]],
  ["a turn context with no model", meta() + start("new") + context("new", null, undefined), listed],
  ["a turn without context", meta() + start("new"), listed],
  ["a completed turn", noEffort + complete("new"), listed],
  ["context from another turn", meta() + start("new") + context("old", null, "gpt-6.2-sol"), listed],
]) test(`does not use a model default with ${name}`, () => {
  const { write, run, cache } = fixture();
  write(text);
  if (models !== undefined) cache(models);
  unavailable(run());
});

test("requires the current thread identity and a unique runtime log", () => {
  const { sessions, write, run } = fixture();
  write(meta() + start("new") + context("new", "max"));
  assert.equal(run({ CODEX_THREAD_ID: "" }).status, 1);
  assert.equal(run({ CODEX_THREAD_ID: "../current" }).status, 1);
  assert.equal(run({ CODEX_THREAD_ID: "missing" }).status, 1);
  writeFileSync(join(sessions, "rollout-duplicate-current.jsonl"), meta() + start("new") + context("new", "low"));
  assert.equal(run().status, 1);
});

test("does not follow a symlink to a different thread's log", symlinks, () => {
  const { file, write, run } = fixture();
  write(meta() + start("new") + context("new", "max"), "other");
  symlinkSync(file("other"), file());
  assert.equal(run().status, 1);
});

test("runs through a linked skill installation", symlinks, () => {
  const { home, write } = fixture();
  write(meta() + start("new") + context("new", "max"));
  const linked = join(home, "linked-helper.mjs");
  symlinkSync(cli, linked);
  const result = spawnSync(process.execPath, [linked], { env: { ...process.env, CODEX_HOME: home, CODEX_THREAD_ID: "current" }, encoding: "utf8" });
  assert.equal(result.status, 0);
  assert.equal(result.stdout.trim(), '{"effort":"max"}');
});
