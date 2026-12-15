import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { checkSpec, renderPage } from "./decision-page.mjs";

const script = join(import.meta.dirname, "decision-page.mjs");

const spec = () => ({
  title: "Webhook retries",
  lead: { now: "Failed deliveries are dropped.", impact: "Customers miss events.", notice: "Late events arrive later." },
  tradeoff: {
    qualities: ["Reliability", "Save cost"],
    rows: [
      { option: "Backoff", cells: [{ level: "high", note: "1 h" }, { level: "high", note: "no service" }] },
      { option: "No retry", cells: [{ level: "low", note: "loses 2%" }, { level: "high", note: "nothing" }] },
    ],
  },
  questions: [
    {
      id: "retry", chip: "Retry rule", question: "How should a failed delivery retry?",
      options: [
        { label: "Backoff", description: "Five tries.", recommended: true, example: "mode: backoff" },
        { label: "No retry", description: "Keep it.", current: true, example: "retry: off" },
      ],
    },
    {
      id: "split", chip: "PR split", question: "How should this ship?",
      options: [
        { label: "One PR", description: "Together." },
        { label: "Two PRs", description: "Retries first.", recommended: true },
      ],
    },
  ],
});

test("a complete spec has no errors", () => {
  assert.deepEqual(checkSpec(spec()), []);
});

test("each question needs exactly one recommended option", () => {
  const s = spec();
  s.questions[1].options[1].recommended = false;
  assert.deepEqual(checkSpec(s), ["questions[1] must mark exactly one option recommended"]);
});

test("examples go on every option of a question or on none", () => {
  const s = spec();
  delete s.questions[0].options[1].example;
  assert.deepEqual(checkSpec(s), ["questions[0] must give every option an example, or none"]);
});

test("a long chip, a question with no question mark, and one option are each refused", () => {
  const s = spec();
  s.questions[0].chip = "Retry strategy";
  s.questions[0].question = "Pick a retry rule";
  s.questions[1].options = [s.questions[1].options[1]];
  assert.deepEqual(checkSpec(s), [
    "questions[0].chip must be 1-12 characters",
    "questions[0].question must end with a question mark",
    "questions[1].options must have 2-4 options",
  ]);
});

test("a tradeoff level outside high, medium, and low is refused", () => {
  const s = spec();
  s.tradeoff.rows[0].cells[0].level = "great";
  assert.deepEqual(checkSpec(s), ["tradeoff.rows[0].cells[0].level must be high, medium, or low"]);
});

test("the page shows every question at once, with tags, write-in, and comment fields", () => {
  const html = renderPage(spec());
  assert.equal(html.match(/<section class="card q"/g).length, 2);
  assert.match(html, /A\. Backoff<span class="tag rec">Recommended<\/span>/);
  assert.match(html, /B\. No retry<span class="tag cur">Current<\/span>/);
  assert.equal(html.match(/<div class="t">Something else<\/div>/g).length, 2);
  assert.equal(html.match(/<textarea id="c-/g).length, 2);
  assert.match(html, /<span class="lvl low">low<\/span>loses 2%/);
});

test("spec text cannot inject markup into the page", () => {
  const s = spec();
  s.title = "</script><script>alert(1)</script>";
  s.questions[0].options[0].description = "<b>bold</b>";
  const html = renderPage(s);
  assert.equal(html.includes("<script>alert(1)"), false);
  assert.match(html, /&lt;b&gt;bold&lt;\/b&gt;/);
});

test("the CLI writes index.html for a valid spec and refuses an invalid one", () => {
  const dir = mkdtempSync(join(tmpdir(), "decision-page-"));
  const good = join(dir, "good.json");
  writeFileSync(good, JSON.stringify(spec()));
  const ok = spawnSync(process.execPath, [script, good, join(dir, "out")], { encoding: "utf8" });
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.stdout.trim(), join(dir, "out", "index.html"));
  assert.match(readFileSync(join(dir, "out", "index.html"), "utf8"), /<title>Webhook retries<\/title>/);

  const s = spec();
  s.questions[0].options[0].recommended = false;
  const bad = join(dir, "bad.json");
  writeFileSync(bad, JSON.stringify(s));
  const refused = spawnSync(process.execPath, [script, bad, join(dir, "bad-out")], { encoding: "utf8" });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /questions\[0\] must mark exactly one option recommended/);
});

test("a null question, option, tradeoff, or row is a spec error, not a crash", () => {
  const s = spec();
  s.questions.push(null);
  s.questions[0].options.push(null);
  s.tradeoff.rows.push(null);
  assert.deepEqual(checkSpec(s), [
    "questions[0] must give every option an example, or none",
    "questions[0].options[2] must be an object",
    "questions[2] must be an object",
    "tradeoff.rows[2] must be an object",
  ]);
  assert.deepEqual(checkSpec({ ...spec(), tradeoff: null }), ["tradeoff must be an object when present"]);
});

test("optional why and note must be text when present", () => {
  const s = spec();
  s.questions[0].why = { text: "x" };
  s.tradeoff.rows[0].cells[0].note = 3;
  assert.deepEqual(checkSpec(s), [
    "questions[0].why must be a non-empty string when present",
    "tradeoff.rows[0].cells[0].note must be a non-empty string when present",
  ]);
});

test("the page claims a copy only when the copy succeeded", async () => {
  const html = renderPage(spec());
  assert.match(html, /<span class="note" id="outnote"><\/span>/);
  const handler = html.match(/document\.getElementById\("copy"\)\.onclick = (async \(\) => \{[\s\S]*?\n\});/)[1];
  const run = async ({ clipboardWorks, execCommandWorks }) => {
    const nodes = {};
    const node = (id) => (nodes[id] ??= { id, textContent: "", value: "", classList: { add() {} } });
    const section = { querySelector: (sel) => (sel === "textarea" ? { value: "" } : { value: "" }) };
    const document = {
      getElementById: node,
      createRange: () => ({ selectNodeContents() {} }),
      execCommand: () => execCommandWorks,
    };
    const form = { querySelector: (sel) => (sel.includes(":checked") ? { value: "A" } : section) };
    const navigator = { clipboard: { writeText: async () => { if (!clipboardWorks) throw new Error("blocked"); } } };
    const getSelection = () => ({ removeAllRanges() {}, addRange() {} });
    const SPEC = spec();
    const optionOf = (q, v) => q.options[v.charCodeAt(0) - 65];
    const pickedValue = () => "A";
    await new Function("document", "form", "navigator", "getSelection", "SPEC", "optionOf", "pickedValue", `return (${handler})();`)(
      document, form, navigator, getSelection, SPEC, optionOf, pickedValue);
    return nodes.outnote.textContent;
  };
  assert.equal(await run({ clipboardWorks: true }), "On your clipboard. Paste it in the chat:");
  assert.equal(await run({ clipboardWorks: false, execCommandWorks: true }), "On your clipboard. Paste it in the chat:");
  assert.equal(await run({ clipboardWorks: false, execCommandWorks: false }), "Copy this text and paste it in the chat:");
});

test("recommended and current must be booleans, and a missing id gives one error", () => {
  const s = spec();
  s.questions[0].options[0].recommended = "yes";
  s.questions[0].options[1].current = 1;
  delete s.questions[1].id;
  assert.deepEqual(checkSpec(s), [
    "questions[0] must mark exactly one option recommended",
    "questions[0].options[0].recommended must be true or false when present",
    "questions[0].options[1].current must be true or false when present",
    "questions[1].id must be kebab-case",
  ]);
});

test("the CLI exits 2 with one line for an output folder it cannot write", () => {
  const dir = mkdtempSync(join(tmpdir(), "decision-page-"));
  const good = join(dir, "good.json");
  writeFileSync(good, JSON.stringify(spec()));
  const result = spawnSync(process.execPath, [script, good, good], { encoding: "utf8" });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /^decision-page: cannot write .*good\.json: /);
  assert.equal(result.stderr.trim().split("\n").length, 1);
});

test("the CLI exits 2 with one line for a spec file it cannot read", () => {
  const dir = mkdtempSync(join(tmpdir(), "decision-page-"));
  const broken = join(dir, "broken.json");
  writeFileSync(broken, "{ not json");
  const result = spawnSync(process.execPath, [script, broken, join(dir, "out")], { encoding: "utf8" });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /^decision-page: cannot read .*broken\.json: /);
  assert.equal(result.stderr.trim().split("\n").length, 1);
});

test("an empty Something else does not count as an answer", () => {
  const html = renderPage(spec());
  const source = html.match(/(function answered\(q\) \{[\s\S]*?\n\})/)[1];
  const answered = (picked, written) => new Function("pickedValue", "form", `${source}; return answered({ id: "retry" });`)(
    () => picked,
    { querySelector: () => ({ value: written }) },
  );
  assert.equal(answered(undefined, ""), false);
  assert.equal(answered("A", ""), true);
  assert.equal(answered("other", "  "), false);
  assert.equal(answered("other", "Postgres, 30 days"), true);
});
