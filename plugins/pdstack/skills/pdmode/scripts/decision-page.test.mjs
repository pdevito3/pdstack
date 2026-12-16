import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  checkSpec, formatForAgent, heredocDelimiter, hostAllowed, mergeThread, parseSend, parseServeArgs, renderPage, route, sendRefusal, unseen,
} from "./decision-page.mjs";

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
  const answerText = html.match(/(function answerText\(\) \{[\s\S]*?\n\})/)[1];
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
    await new Function("document", "form", "navigator", "getSelection", "SPEC", "optionOf", "pickedValue", `${answerText}; return (${handler})();`)(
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

const line = (message) => `${JSON.stringify(message)}\n`;
const user = (at, text, kind = "chat") => ({ id: at, at, from: "user", kind, text });
const agent = (at, text) => ({ id: at, at, from: "agent", kind: "chat", text });

test("route sends api paths to the page folder they sit in, and everything else to static files", () => {
  assert.deepEqual(route("GET", "/retries/api/thread"), { type: "thread", dir: ["retries"] });
  assert.deepEqual(route("POST", "/a/b/api/send"), { type: "send", dir: ["a", "b"] });
  assert.deepEqual(route("POST", "/retries/api/thread"), { type: "method-not-allowed", allow: "GET" });
  assert.deepEqual(route("GET", "/retries/api/send"), { type: "method-not-allowed", allow: "POST" });
  assert.deepEqual(route("GET", "/retries"), { type: "static", segments: ["retries"], trailingSlash: false });
  assert.deepEqual(route("HEAD", "/my%20page/"), { type: "static", segments: ["my page"], trailingSlash: true });
  assert.deepEqual(route("DELETE", "/x"), { type: "method-not-allowed", allow: "GET, HEAD" });
});

test("route refuses a path that could leave the root", () => {
  for (const path of ["/../etc/passwd", "/a/%2e%2e/%2e%2e/x", "/a%2F..%2F..%2Fx", "/a\\..\\x", "/a%00b"]) {
    assert.deepEqual(route("GET", path), { type: "forbidden" }, path);
  }
  assert.deepEqual(route("GET", "/%E0%A4%A"), { type: "bad-request" });
});

test("a send body must be JSON with kind answers or chat and some text", () => {
  const stamp = { id: "m1", at: "2026-12-15T10:00:00.000Z" };
  assert.deepEqual(parseSend(JSON.stringify({ kind: "chat", text: "  why B?\n" }), stamp), {
    message: { id: "m1", at: "2026-12-15T10:00:00.000Z", from: "user", kind: "chat", text: "why B?" },
  });
  assert.equal(parseSend(JSON.stringify({ kind: "answers", text: "1. A" }), stamp).message.kind, "answers");
  assert.ok(parseSend("not json", stamp).error);
  assert.ok(parseSend(JSON.stringify({ kind: "agent", text: "hi" }), stamp).error);
  assert.ok(parseSend(JSON.stringify({ kind: "chat", text: "   " }), stamp).error);
  assert.ok(parseSend(JSON.stringify({ kind: "chat", text: 3 }), stamp).error);
  assert.ok(parseSend("null", stamp).error);
});

test("the thread interleaves user and agent messages by time and numbers user messages by inbox line", () => {
  const inbox = line(user("2026-12-15T10:00:00Z", "answers", "answers")) + line(user("2026-12-15T10:02:00Z", "why?"));
  const outbox = line(agent("2026-12-15T10:01:00Z", "thanks"));
  const thread = mergeThread(inbox, outbox);
  assert.deepEqual(thread.map((m) => [m.from, m.text, m.index]), [
    ["user", "answers", 0], ["agent", "thanks", undefined], ["user", "why?", 1],
  ]);
  assert.deepEqual(mergeThread("", ""), []);
});

test("a half-written last line is neither shown nor counted until it ends", () => {
  const inbox = line(user("2026-12-15T10:00:00Z", "one")) + '{"id":"x","at":"2026-12-15T10';
  assert.equal(mergeThread(inbox, "").length, 1);
  assert.deepEqual(unseen(inbox, 0), { messages: [user("2026-12-15T10:00:00Z", "one")], seen: 1 });
});

test("unseen returns only the inbox lines past the seen count", () => {
  const inbox = line(user("2026-12-15T10:00:00Z", "one")) + line(user("2026-12-15T10:01:00Z", "two"));
  assert.deepEqual(unseen(inbox, 1).messages.map((m) => m.text), ["two"]);
  assert.deepEqual(unseen(inbox, 2), { messages: [], seen: 2 });
  assert.deepEqual(unseen("", 0), { messages: [], seen: 0 });
});

const rendered = () => {
  const root = mkdtempSync(join(tmpdir(), "decision-page-"));
  const specFile = join(root, "input.json");
  writeFileSync(specFile, JSON.stringify(spec()));
  const result = spawnSync(process.execPath, [script, specFile, join(root, "retries")], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return { root, dir: join(root, "retries") };
};

test("render writes .decision-page.json beside index.html, which marks the folder as a live decision", () => {
  const { dir } = rendered();
  assert.deepEqual(JSON.parse(readFileSync(join(dir, ".decision-page.json"), "utf8")), spec());
});

const run = (args, input) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8", input });

test("reply appends an agent message from arguments or stdin, and refuses a folder with no page", () => {
  const { dir } = rendered();
  assert.equal(run(["reply", dir, "B keeps", "the queue"]).status, 0);
  assert.equal(run(["reply", dir], "From stdin\n").status, 0);
  const sent = readFileSync(join(dir, "outbox.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(sent.map((m) => [m.from, m.kind, m.text]), [["agent", "chat", "B keeps the queue"], ["agent", "chat", "From stdin"]]);
  assert.equal(run(["reply", dir], "  ").status, 2);
  const bare = mkdtempSync(join(tmpdir(), "decision-page-"));
  const refused = run(["reply", bare, "hi"]);
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /not a rendered decision page/);
});

test("wait prints only new user messages, tells the agent how to reply, and records them as seen", () => {
  const { dir } = rendered();
  writeFileSync(join(dir, "inbox.jsonl"), line(user("2026-12-15T10:00:00Z", "Already read")) + line(user("2026-12-15T10:01:00Z", "1. Retry rule: A. Backoff", "answers")));
  writeFileSync(join(dir, "seen"), "1\n");
  const result = run(["wait", dir]);
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /Already read/);
  assert.match(result.stdout, /\[answers\] 2026-12-15T10:01:00Z\n1\. Retry rule: A\. Backoff/);
  assert.match(result.stdout, /decision-page\.mjs' reply '.*' <<'(DECISION_PAGE_[0-9a-f]{8})'\n<text>\n\1\n/);
  assert.match(result.stdout, /decision-page\.mjs' wait '.*' again/);
  assert.equal(readFileSync(join(dir, "seen"), "utf8").trim(), "2");
});

test("the reply command wait prints keeps a reply line of EOF as text and runs none of the reply as shell", () => {
  const { dir } = rendered();
  writeFileSync(join(dir, "inbox.jsonl"), line(user("2026-12-15T10:00:00Z", "hi")));
  const printed = run(["wait", dir]).stdout;
  const command = printed.split("\n").find((l) => l.includes("' reply '"));
  const delimiter = command.match(/<<'(.+)'$/)[1];
  const pwned = join(dir, "pwned");
  const text = `Line one\nEOF\ntouch '${pwned}'`;
  const shell = spawnSync("sh", ["-c", `${command}\n${text}\n${delimiter}\n`], { encoding: "utf8" });
  assert.equal(shell.status, 0, shell.stderr);
  assert.equal(existsSync(pwned), false);
  assert.equal(JSON.parse(readFileSync(join(dir, "outbox.jsonl"), "utf8")).text, text);
  assert.notEqual(heredocDelimiter(), heredocDelimiter());
});

const JSON_TYPE = { "content-type": "application/json" };

const get = (port, path, method = "GET", headers = {}) => new Promise((done, fail) => {
  const req = request({ host: "127.0.0.1", port, path, method, headers }, (res) => {
    let body = "";
    res.on("data", (c) => { body += c; });
    res.on("end", () => done({ status: res.statusCode, headers: res.headers, body }));
  });
  req.on("error", fail);
  req.end();
});

async function startServer(root) {
  const child = spawn(process.execPath, [script, "serve", root, "--port", "0"], { stdio: ["ignore", "pipe", "pipe"] });
  const [chunk] = await once(child.stdout, "data");
  const port = Number(String(chunk).match(/:(\d+)\/$/m)[1]);
  return { child, port, base: `http://127.0.0.1:${port}` };
}

test("serve: chat goes to the inbox, wait hears it, reply comes back on the thread", async (t) => {
  const { root, dir } = rendered();
  const { child, base } = await startServer(root);
  t.after(() => child.kill());
  const waiter = spawn(process.execPath, [script, "wait", dir], { stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => waiter.kill());
  let heard = "";
  waiter.stdout.on("data", (c) => { heard += c; });

  const empty = await (await fetch(`${base}/retries/api/thread`)).json();
  assert.deepEqual(empty, { live: true, messages: [], seen: 0 });

  const sent = await fetch(`${base}/retries/api/send`, { method: "POST", headers: JSON_TYPE, body: JSON.stringify({ kind: "chat", text: "Why B?" }) });
  assert.equal(sent.status, 200);
  assert.ok((await sent.json()).id);

  const [code] = await once(waiter, "exit");
  assert.equal(code, 0);
  assert.match(heard, /\[chat\] .*\nWhy B\?/);

  assert.equal(run(["reply", dir, "B keeps the queue."]).status, 0);
  const thread = await (await fetch(`${base}/retries/api/thread`)).json();
  assert.deepEqual(thread.messages.map((m) => [m.from, m.text]), [["user", "Why B?"], ["agent", "B keeps the queue."]]);
  assert.equal(thread.seen, 1);
});

test("serve refuses a bad send and a body over 64 KB, and keeps the inbox clean", async (t) => {
  const { root, dir } = rendered();
  const { child, base } = await startServer(root);
  t.after(() => child.kill());
  const post = (body) => fetch(`${base}/retries/api/send`, { method: "POST", headers: JSON_TYPE, body });
  assert.equal((await post(JSON.stringify({ kind: "vote", text: "x" }))).status, 400);
  assert.equal((await post(JSON.stringify({ kind: "chat", text: "" }))).status, 400);
  assert.equal((await post(JSON.stringify({ kind: "chat", text: "x".repeat(70 * 1024) }))).status, 413);
  assert.equal((await fetch(`${base}/retries/api/thread`, { method: "POST" })).status, 405);
  assert.equal(readFileSync(join(dir, "inbox.jsonl"), { encoding: "utf8", flag: "a+" }), "");
});

test("serve is a static file server for the rest of the folder", async (t) => {
  const { root } = rendered();
  mkdirSync(join(root, "report"));
  writeFileSync(join(root, "report", "index.html"), "<h1>report</h1>");
  writeFileSync(join(root, "notes.css"), "body{}");
  writeFileSync(join(root, "secret.txt"), "inside");
  const { child, port, base } = await startServer(root);
  t.after(() => child.kill());

  const page = await fetch(`${base}/retries/`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-type"), /^text\/html/);
  assert.match(await page.text(), /<title>Webhook retries<\/title>/);

  const report = await fetch(`${base}/report/`);
  assert.equal(await report.text(), "<h1>report</h1>");
  assert.match((await fetch(`${base}/notes.css`)).headers.get("content-type"), /^text\/css/);

  const redirect = await get(port, "/report?x=1");
  assert.equal(redirect.status, 301);
  assert.equal(redirect.headers.location, "report/?x=1");

  assert.equal((await get(port, "/report/api/thread")).status, 404);
  assert.equal((await fetch(`${base}/report/api/send`, { method: "POST", headers: JSON_TYPE, body: "{}" })).status, 404);
  assert.equal((await get(port, "/missing.html")).status, 404);
  assert.equal((await get(port, "/retries/../../etc/passwd")).status, 403);
  assert.equal((await get(port, "/report/%2e%2e/secret.txt")).status, 403);
  assert.equal((await get(port, "/")).status, 200);
});

test("hostAllowed accepts loopback, Tailscale, and named hosts, and refuses a rebinding name", () => {
  const table = [
    ["127.0.0.1:18090", [], true],
    ["localhost:18090", [], true],
    ["LOCALHOST", [], true],
    ["[::1]:18090", [], true],
    ["[::1]", [], true],
    ["[::1]evil.example.com", [], false],
    ["[::1]evil.example.com:18090", [], false],
    ["[::1]:18090evil", [], false],
    ["[::1]:", [], false],
    ["[fd7a::2]:18090", ["[fd7a::2]"], true],
    ["pauls-mac.tail1234.ts.net", [], true],
    ["box.example.ts.net:443", [], true],
    ["evil.example.com:18090", [], false],
    ["127.0.0.1.evil.example.com", [], false],
    ["ts.net.evil.example.com", [], false],
    ["192.168.1.5:18090", [], false],
    ["192.168.1.5:18090", ["192.168.1.5"], true],
    ["Box.Lan", ["box.lan"], true],
    ["", [], false],
    [undefined, [], false],
  ];
  for (const [host, allow, want] of table) assert.equal(hostAllowed(host, allow), want, String(host));
});

test("sendRefusal admits a same-origin JSON send and refuses a cross-site or non-JSON one", () => {
  const host = "127.0.0.1:18090";
  const json = "application/json";
  const table = [
    [{ host, "content-type": json }, null],
    [{ host, "content-type": "application/json; charset=utf-8" }, null],
    [{ host, "content-type": json, origin: "http://127.0.0.1:18090", "sec-fetch-site": "same-origin" }, null],
    [{ host: "box.x.ts.net", "content-type": json, origin: "https://box.x.ts.net", "x-forwarded-proto": "https" }, null],
    [{ host, "content-type": "text/plain" }, 415],
    [{ host }, 415],
    [{ host, "content-type": "application/x-www-form-urlencoded", origin: "https://evil.example" }, 415],
    [{ host, "content-type": json, origin: "https://evil.example" }, 403],
    [{ host, "content-type": json, origin: "null" }, 403],
    [{ host, "content-type": json, origin: "https://127.0.0.1:18090" }, 403],
    [{ host, "content-type": json, "sec-fetch-site": "cross-site" }, 403],
    [{ host, "content-type": json, "sec-fetch-site": "same-site" }, 403],
  ];
  for (const [headers, want] of table) assert.equal(sendRefusal(headers)?.status ?? null, want, JSON.stringify(headers));
});

test("parseServeArgs refuses a flag with no value instead of falling back to all interfaces", () => {
  assert.deepEqual(parseServeArgs(["/r"]), { options: { root: "/r", port: 18090, host: "127.0.0.1", allowHosts: [] } });
  assert.deepEqual(parseServeArgs(["/r", "--port", "0", "--allow-host", "Box.lan", "--allow-host", "10.0.0.2"]).options.allowHosts, ["box.lan", "10.0.0.2"]);
  for (const args of [["/r", "--host"], ["/r", "--host", "--port", "1"], ["/r", "--port"], ["/r", "--allow-host"], ["/r", "--hots", "x"], ["/r", "--port", "x"], []]) {
    assert.ok(parseServeArgs(args).error, JSON.stringify(args));
  }
  const refused = run(["serve", mkdtempSync(join(tmpdir(), "decision-page-")), "--host"]);
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /--host needs a value/);
});

test("formatForAgent quotes paths and gives the reply as a quoted heredoc with the delimiter it is given", () => {
  const out = formatForAgent([{ kind: "chat", at: "t", text: "hi" }], { script: "/a b/x.mjs", dir: "/p/it's", delimiter: "DECISION_PAGE_0a1b2c3d" });
  assert.match(out, /node '\/a b\/x\.mjs' reply '\/p\/it'\\''s' <<'DECISION_PAGE_0a1b2c3d'\n<text>\nDECISION_PAGE_0a1b2c3d\n/);
  assert.match(out, /node '\/a b\/x\.mjs' wait '\/p\/it'\\''s' again/);
});

test("route treats a trailing dot like a trailing slash, so the root never redirects", () => {
  assert.deepEqual(route("GET", "/."), { type: "static", segments: [], trailingSlash: true });
  assert.deepEqual(route("GET", "/a/."), { type: "static", segments: ["a"], trailingSlash: true });
});

test("serve refuses a cross-site send and a rebinding Host, and admits the page's own send", async (t) => {
  const { root, dir } = rendered();
  const { child, port } = await startServer(root);
  t.after(() => child.kill());
  const body = JSON.stringify({ kind: "chat", text: "forged" });
  const post = (headers) => new Promise((done, fail) => {
    const req = request({ host: "127.0.0.1", port, path: "/retries/api/send", method: "POST", headers }, (res) => { res.resume(); res.on("end", () => done(res.statusCode)); });
    req.on("error", fail);
    req.end(body);
  });
  assert.equal(await post({ "content-type": "text/plain", origin: "https://evil.example", "sec-fetch-site": "cross-site" }), 415);
  assert.equal(await post({ "content-type": "application/json", origin: "https://evil.example" }), 403);
  assert.equal(await post({ host: "evil.example.com:80", "content-type": "application/json" }), 421);
  assert.equal((await get(port, "/retries/api/thread", "GET", { host: "evil.example.com" })).status, 421);
  assert.equal((await get(port, "/retries/", "GET", { host: "box.tail1234.ts.net" })).status, 200);
  assert.equal(readFileSync(join(dir, "inbox.jsonl"), { encoding: "utf8", flag: "a+" }), "");
  assert.equal(await post({ "content-type": "application/json", origin: `http://127.0.0.1:${port}`, "sec-fetch-site": "same-origin" }), 200);
  assert.equal(await post({ host: "box.tail1234.ts.net", "x-forwarded-proto": "https", origin: "https://box.tail1234.ts.net", "content-type": "application/json" }), 200);
});

test("serve answers an unreadable file or folder with an error and keeps serving", { skip: process.platform === "win32" ? "chmod cannot make a file unreadable" : false }, async (t) => {
  const { root } = rendered();
  writeFileSync(join(root, "locked.txt"), "secret");
  mkdirSync(join(root, "locked"));
  chmodSync(join(root, "locked.txt"), 0o000);
  chmodSync(join(root, "locked"), 0o000);
  t.after(() => { chmodSync(join(root, "locked.txt"), 0o644); chmodSync(join(root, "locked"), 0o755); });
  const { child, port } = await startServer(root);
  t.after(() => child.kill());
  assert.equal((await get(port, "/locked.txt")).status, 500);
  assert.equal((await get(port, "/locked/")).status, 500);
  assert.equal(child.exitCode, null);
  assert.equal((await get(port, "/retries/")).status, 200);
});

test("serve lists the root for /. and links names that look like URLs as relative paths", async (t) => {
  const { root } = rendered();
  writeFileSync(join(root, "notes#1.txt"), "x");
  if (process.platform !== "win32") writeFileSync(join(root, "javascript:alert(1)"), "x");
  const { child, port } = await startServer(root);
  t.after(() => child.kill());
  const dot = await get(port, "/.");
  assert.equal(dot.status, 200);
  assert.equal(dot.headers.location, undefined);
  assert.match(dot.body, /href="retries\/"/);
  assert.match(dot.body, /href="notes%231.txt"/);
  if (process.platform !== "win32") assert.match(dot.body, /href="javascript%3Aalert\(1\)"/);
});

test("serve gives no API to a folder that holds only a spec.json", async (t) => {
  const { root } = rendered();
  mkdirSync(join(root, "other"));
  writeFileSync(join(root, "other", "spec.json"), JSON.stringify(spec()));
  const { child, port, base } = await startServer(root);
  t.after(() => child.kill());
  assert.equal((await get(port, "/other/api/thread")).status, 404);
  assert.equal((await fetch(`${base}/other/api/send`, { method: "POST", headers: JSON_TYPE, body: JSON.stringify({ kind: "chat", text: "x" }) })).status, 404);
  assert.equal(existsSync(join(root, "other", "inbox.jsonl")), false);
});

test("a second wait on the same page is refused while the first runs, and takes over a dead one's lock", async (t) => {
  const { dir } = rendered();
  const first = spawn(process.execPath, [script, "wait", dir], { stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => first.kill());
  while (!existsSync(join(dir, "wait.lock"))) await new Promise((done) => setTimeout(done, 20));
  const second = run(["wait", dir]);
  assert.equal(second.status, 2);
  assert.match(second.stderr, new RegExp(`another wait \\(pid ${first.pid}\\)`));
  first.kill("SIGTERM");
  await once(first, "exit");
  if (process.platform !== "win32") assert.equal(existsSync(join(dir, "wait.lock")), false);

  const dead = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" }).stdout;
  writeFileSync(join(dir, "wait.lock"), `${dead}\n`);
  writeFileSync(join(dir, "inbox.jsonl"), line(user("2026-12-15T10:00:00Z", "hello")));
  const takeover = run(["wait", dir]);
  assert.equal(takeover.status, 0, takeover.stderr);
  assert.match(takeover.stdout, /hello/);
  assert.equal(existsSync(join(dir, "wait.lock")), false);
});

test("render clears the thread when a reused folder gets a new decision, and keeps it for the same one", () => {
  const { root, dir } = rendered();
  const fill = () => { for (const name of ["inbox.jsonl", "outbox.jsonl", "seen"]) writeFileSync(join(dir, name), "x\n"); };
  const specFile = join(root, "input.json");
  fill();
  assert.equal(run([specFile, dir]).status, 0);
  assert.equal(readFileSync(join(dir, "inbox.jsonl"), "utf8"), "x\n");
  writeFileSync(specFile, JSON.stringify({ ...spec(), title: "Cache size" }));
  assert.equal(run([specFile, dir]).status, 0);
  for (const name of ["inbox.jsonl", "outbox.jsonl", "seen"]) assert.equal(existsSync(join(dir, name)), false, name);
});

test("the wait lock holds a pid from the moment it exists, and leaves no temp file behind", async (t) => {
  const { dir } = rendered();
  const lock = join(dir, "wait.lock");
  const waiter = spawn(process.execPath, [script, "wait", dir], { stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => waiter.kill());
  const reads = [];
  while (!reads.some((text) => text !== "")) {
    try { reads.push(readFileSync(lock, "utf8")); } catch { /* not created yet */ }
  }
  assert.deepEqual(reads.filter((text) => text !== `${waiter.pid}\n`), []);
  await new Promise((done) => setTimeout(done, 200));
  assert.deepEqual(readdirSync(dir).filter((name) => name.startsWith("wait.lock")), ["wait.lock"]);
});

test("a wait that lost its lock exits 2 before delivering, and leaves the messages unseen", async (t) => {
  const { dir } = rendered();
  const lock = join(dir, "wait.lock");
  const waiter = spawn(process.execPath, [script, "wait", dir], { stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => waiter.kill());
  let stdout = "";
  let stderr = "";
  waiter.stdout.on("data", (chunk) => { stdout += chunk; });
  waiter.stderr.on("data", (chunk) => { stderr += chunk; });
  const owns = () => existsSync(lock) && readFileSync(lock, "utf8") === `${waiter.pid}\n` && !existsSync(`${lock}.${waiter.pid}`);
  while (!owns()) await new Promise((done) => setTimeout(done, 20));
  writeFileSync(lock, `${process.pid}\n`);
  writeFileSync(join(dir, "inbox.jsonl"), line(user("2026-12-15T10:00:00Z", "hello")));
  const [code] = await once(waiter, "exit");
  assert.equal(code, 2);
  assert.equal(stdout, "");
  assert.match(stderr, /another wait took over/);
  assert.equal(existsSync(join(dir, "seen")), false);
  assert.equal(readFileSync(lock, "utf8"), `${process.pid}\n`);
});
