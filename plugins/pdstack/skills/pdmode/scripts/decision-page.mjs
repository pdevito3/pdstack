#!/usr/bin/env node
import { randomBytes, randomUUID } from "node:crypto";
import os from "node:os";
import {
  appendFileSync, closeSync, createReadStream, existsSync, fstatSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { extname, join, resolve } from "node:path";
import process from "node:process";
import { pipeline } from "node:stream";
import { fileURLToPath } from "node:url";

const LEVELS = new Set(["high", "medium", "low"]);
const CHIP_MAX = 12;

export function checkSpec(spec) {
  const errors = [];
  const need = (ok, message) => { if (!ok) errors.push(message); };
  const text = (value) => typeof value === "string" && value.trim() !== "";
  const object = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
  const optionalText = (value, at) => need(value === undefined || text(value), `${at} must be a non-empty string when present`);
  need(text(spec?.title), "title must be a non-empty string");
  for (const key of ["now", "impact", "notice"]) need(text(spec?.lead?.[key]), `lead.${key} must be a non-empty string`);
  optionalText(spec?.lead?.fits, "lead.fits");
  const questions = Array.isArray(spec?.questions) ? spec.questions : [];
  need(questions.length > 0, "questions must be a non-empty array");
  const ids = new Set();
  questions.forEach((q, qi) => {
    const at = `questions[${qi}]`;
    if (!object(q)) return need(false, `${at} must be an object`);
    const validId = text(q.id) && /^[a-z][a-z0-9-]*$/.test(q.id);
    need(validId, `${at}.id must be kebab-case`);
    if (validId) need(!ids.has(q.id), `${at}.id "${q.id}" is not unique`);
    ids.add(q.id);
    need(text(q.chip) && q.chip.length <= CHIP_MAX, `${at}.chip must be 1-${CHIP_MAX} characters`);
    need(text(q.question) && q.question.trim().endsWith("?"), `${at}.question must end with a question mark`);
    optionalText(q.why, `${at}.why`);
    const options = Array.isArray(q.options) ? q.options : [];
    need(options.length >= 2 && options.length <= 4, `${at}.options must have 2-4 options`);
    need(options.filter((o) => o?.recommended === true).length === 1, `${at} must mark exactly one option recommended`);
    need(options.filter((o) => o?.current === true).length <= 1, `${at} can mark at most one option current`);
    const withExample = options.filter((o) => o?.example !== undefined).length;
    need(withExample === 0 || withExample === options.length, `${at} must give every option an example, or none`);
    options.forEach((o, oi) => {
      if (!object(o)) return need(false, `${at}.options[${oi}] must be an object`);
      need(text(o.label), `${at}.options[${oi}].label must be a non-empty string`);
      need(text(o.description), `${at}.options[${oi}].description must be a non-empty string`);
      optionalText(o.example, `${at}.options[${oi}].example`);
      for (const flag of ["recommended", "current"]) {
        need(o[flag] === undefined || typeof o[flag] === "boolean", `${at}.options[${oi}].${flag} must be true or false when present`);
      }
    });
  });
  const tradeoff = spec?.tradeoff;
  if (tradeoff !== undefined && !object(tradeoff)) need(false, "tradeoff must be an object when present");
  else if (tradeoff !== undefined) {
    const qualities = Array.isArray(tradeoff.qualities) ? tradeoff.qualities : [];
    need(qualities.length >= 2 && qualities.every(text), "tradeoff.qualities must name 2 or more qualities");
    const rows = Array.isArray(tradeoff.rows) ? tradeoff.rows : [];
    need(rows.length >= 2, "tradeoff.rows must have 2 or more rows");
    rows.forEach((row, ri) => {
      if (!object(row)) return need(false, `tradeoff.rows[${ri}] must be an object`);
      need(text(row.option), `tradeoff.rows[${ri}].option must be a non-empty string`);
      const cells = Array.isArray(row.cells) ? row.cells : [];
      need(cells.length === qualities.length, `tradeoff.rows[${ri}].cells must have one cell per quality`);
      cells.forEach((cell, ci) => {
        need(LEVELS.has(cell?.level), `tradeoff.rows[${ri}].cells[${ci}].level must be high, medium, or low`);
        optionalText(cell?.note, `tradeoff.rows[${ri}].cells[${ci}].note`);
      });
    });
  }
  return errors;
}

const esc = (value) => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const letter = (index) => String.fromCharCode(65 + index);

function renderTradeoff(tradeoff) {
  if (!tradeoff) return "";
  const head = `<tr><th></th>${tradeoff.qualities.map((q) => `<th>${esc(q)}</th>`).join("")}</tr>`;
  const rows = tradeoff.rows.map((row) => `<tr><td>${esc(row.option)}</td>${row.cells
    .map((cell) => `<td><span class="lvl ${cell.level}">${cell.level}</span>${esc(cell.note ?? "")}</td>`).join("")}</tr>`);
  return `<div class="tradewrap"><table class="trade">${head}${rows.join("")}</table></div>`;
}

function renderQuestion(q, qi) {
  const hasExample = q.options.some((o) => o.example !== undefined);
  const options = q.options.map((o, oi) => {
    const tags = `${o.recommended ? '<span class="tag rec">Recommended</span>' : ""}${o.current ? '<span class="tag cur">Current</span>' : ""}`;
    return `<label class="opt"><input type="radio" name="${q.id}" value="${letter(oi)}"><div><div class="t">${letter(oi)}. ${esc(o.label)}${tags}</div><div class="d">${esc(o.description)}</div></div></label>`;
  });
  options.push(`<label class="opt other"><input type="radio" name="${q.id}" value="other"><div class="grow"><div class="t">Something else</div><input type="text" aria-label="Your own answer" placeholder="Write your own answer"></div></label>`);
  const example = hasExample ? `<div class="pv"><div class="lbl"></div><pre></pre></div>` : "";
  return `<section class="card q" data-q="${q.id}">
<div class="qhead"><span class="chip">${esc(q.chip)}</span><h3>${qi + 1}. ${esc(q.question)}</h3></div>
${q.why ? `<p class="why">${esc(q.why)}</p>` : ""}
<div class="opts${hasExample ? "" : " nopreview"}"><div class="list">${options.join("")}</div>${example}</div>
<div class="comment"><label for="c-${q.id}">Comment (optional)</label><textarea id="c-${q.id}" rows="1"></textarea></div>
</section>`;
}

export function renderPage(spec) {
  const data = JSON.stringify({ title: spec.title, questions: spec.questions }).replace(/</g, "\\u003c");
  const lead = spec.lead;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(spec.title)}</title>
<style>${STYLE}</style>
</head>
<body>
<main class="wrap">
<section class="card lead">
<h1>${esc(spec.title)}</h1>
<p><span class="k">Now</span>${esc(lead.now)}</p>
<p><span class="k">Impact</span>${esc(lead.impact)}</p>
<p><span class="k">You will notice</span>${esc(lead.notice)}</p>
${lead.fits ? `<details><summary>How this fits</summary><p>${esc(lead.fits)}</p></details>` : ""}
${renderTradeoff(spec.tradeoff)}
</section>
<form id="form">
${spec.questions.map(renderQuestion).join("\n")}
</form>
<section class="card thread" id="thread" hidden>
<h2>Talk to the agent</h2>
<div class="msgs" id="msgs" aria-live="polite"></div>
<div class="compose"><textarea id="chatbox" rows="2" aria-label="Message to the agent" placeholder="Ask the agent anything. Enter sends, Shift+Enter adds a line."></textarea><button type="button" id="chatsend">Send</button></div>
<div class="note" id="chatnote"></div>
</section>
<div class="bar"><span class="count" id="count"></span><button type="button" class="ghost" id="pickrec">Pick recommended</button><button type="button" id="copy" disabled>Copy answers</button><button type="button" id="send" hidden disabled>Send answers</button></div>
<div class="out" id="out"><span class="note" id="outnote"></span><pre id="outpre"></pre></div>
</main>
<script>const SPEC = ${data};
${SCRIPT}</script>
</body>
</html>
`;
}

const STYLE = `
:root{--bg:#f6f7f9;--card:#fff;--ink:#16181d;--muted:#5d6470;--line:#e3e6eb;--accent:#2f6bff;--accent-soft:#eaf0ff;--rec:#127a4a;--rec-soft:#e4f5ec;--cur:#7a5a12;--cur-soft:#f8f0dc;--low:#b42323;--low-soft:#f9e3e3;--edge:rgba(0,0,0,.14);--mono:ui-monospace,"SF Mono",Menlo,monospace}
@media (prefers-color-scheme:dark){:root{--bg:#0f1115;--card:#171a20;--ink:#e8eaee;--muted:#9aa1ad;--line:#2a2f38;--accent:#6b94ff;--accent-soft:#1d2740;--rec:#4cc38a;--rec-soft:#15281f;--cur:#e0b65a;--cur-soft:#2c2415;--low:#ff8b8b;--low-soft:#3a1a1a;--edge:rgba(255,255,255,.16)}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
.wrap{max-width:880px;margin:0 auto;padding:28px 20px 40px}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:20px 22px;margin-bottom:16px}
.lead h1{font-size:18px;margin:0 0 10px}.lead p{margin:0 0 8px}
.lead .k{color:var(--muted);font-weight:600;font-size:12px;text-transform:uppercase;letter-spacing:.04em;margin-right:6px}
details{margin-top:10px}summary{cursor:pointer;color:var(--accent);font-size:14px}
.tradewrap{overflow-x:auto;margin:12px 0 4px;background:linear-gradient(to left,var(--card),var(--card)) right/24px 100% no-repeat local,linear-gradient(to left,var(--edge),transparent) right/16px 100% no-repeat scroll}
table.trade{border-collapse:collapse;width:100%;min-width:560px;font-size:13px}
table.trade th,table.trade td{text-align:left;padding:7px 10px;border-bottom:1px solid var(--line);vertical-align:top;white-space:nowrap}
table.trade th{color:var(--muted);font-weight:600}
.lvl{display:inline-block;min-width:54px;font:600 11px var(--mono);padding:2px 6px;border-radius:5px;margin-right:6px;text-align:center}
.lvl.high{background:var(--rec-soft);color:var(--rec)}.lvl.medium{background:var(--cur-soft);color:var(--cur)}.lvl.low{background:var(--low-soft);color:var(--low)}
.q{padding:0;overflow:hidden}
.qhead{padding:18px 22px 6px;display:flex;gap:10px;align-items:baseline}
.chip{font:600 11px var(--mono);color:var(--accent);background:var(--accent-soft);padding:2px 8px;border-radius:999px;white-space:nowrap}
.q h3{margin:0;font-size:16px}.why{padding:0 22px 10px;color:var(--muted);font-size:14px;margin:0}
.opts{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);border-top:1px solid var(--line)}
.opts.nopreview{grid-template-columns:1fr}
.list{padding:10px;border-right:1px solid var(--line)}.opts.nopreview .list{border-right:0}
.opt{display:flex;gap:10px;padding:10px 12px;border-radius:9px;cursor:pointer;border:1px solid transparent}
.opt:hover{background:var(--bg)}.opt.picked{border-color:var(--accent);background:var(--accent-soft)}
.opt input[type=radio]{margin-top:4px;accent-color:var(--accent)}.grow{flex:1}
.t{font-weight:600}.d{color:var(--muted);font-size:13.5px}
.tag{font:600 10.5px var(--mono);padding:1px 6px;border-radius:5px;margin-left:6px;vertical-align:1px}
.tag.rec{background:var(--rec-soft);color:var(--rec)}.tag.cur{background:var(--cur-soft);color:var(--cur)}
.other input[type=text]{display:none;margin-top:6px}.other.picked input[type=text]{display:block}
.pv{padding:14px;background:var(--bg);min-width:0}.lbl{font-size:12px;color:var(--muted);margin-bottom:6px}
.pv pre{margin:0;font:12.5px/1.55 var(--mono);white-space:pre;overflow-x:auto;background:var(--card);border:1px solid var(--line);border-radius:8px;padding:12px;min-height:150px}
.comment{border-top:1px solid var(--line);padding:12px 22px 16px}.comment label{font-size:13px;color:var(--muted);display:block;margin-bottom:6px}
textarea,input[type=text]{width:100%;font:inherit;font-size:14px;color:var(--ink);background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:8px 10px}
textarea{min-height:40px;resize:vertical}
textarea:focus,input[type=text]:focus{outline:2px solid var(--accent-soft);border-color:var(--accent)}
.bar{position:sticky;bottom:0;background:var(--card);border:1px solid var(--line);border-radius:12px;padding:12px 16px;display:flex;align-items:center;gap:12px;box-shadow:0 -6px 20px rgba(0,0,0,.06)}
.count{color:var(--muted);font-size:14px}.count b{color:var(--ink)}
.bar button{white-space:nowrap;margin-left:auto;font:inherit;font-weight:600;border:0;background:var(--accent);color:#fff;border-radius:9px;padding:9px 16px;cursor:pointer}
.bar button:disabled{opacity:.45;cursor:not-allowed}
.bar button.ghost{margin-left:0;background:none;color:var(--accent);border:1px solid var(--line)}
.out{display:none;margin-top:12px}.out.on{display:block}.note{color:var(--muted);font-size:13px}
.out pre{font:13px/1.55 var(--mono);background:#15171c;color:#d7dae0;padding:14px;border-radius:10px;white-space:pre-wrap;margin:6px 0 0}
[hidden]{display:none!important}
.bar #copy.ghost{margin-left:auto}.bar #send{margin-left:0}
.thread h2{font-size:16px;margin:0 0 12px}
.msgs{display:flex;flex-direction:column;gap:8px;max-height:420px;overflow-y:auto;margin-bottom:12px}
.msgs .empty{color:var(--muted);font-size:14px;margin:0}
.msg{max-width:85%;padding:8px 12px;border-radius:10px;border:1px solid var(--line);background:var(--bg)}
.msg.user{align-self:flex-end;background:var(--accent-soft);border-color:transparent}
.msg .meta{font-size:12px;color:var(--muted);margin-bottom:2px}.msg .seen{color:var(--rec);font-weight:600;margin-left:6px}
.msg .body{white-space:pre-wrap;overflow-wrap:anywhere;font-size:14px}.msg.answers .body{font:12.5px/1.55 var(--mono)}
.compose{display:flex;gap:10px;align-items:flex-end}.compose textarea{flex:1}
.compose button{white-space:nowrap;font:inherit;font-weight:600;border:0;background:var(--accent);color:#fff;border-radius:9px;padding:9px 16px;cursor:pointer}
.compose button:disabled{opacity:.45;cursor:not-allowed}#chatnote:not(:empty){margin-top:8px}
@media (max-width:720px){.opts{grid-template-columns:1fr}.list{border-right:0;border-bottom:1px solid var(--line)}.bar{flex-wrap:wrap}.bar .count{width:100%}.bar button,.bar button.ghost,.bar #copy.ghost{flex:1;margin-left:0}.msg{max-width:100%}}
`;

const SCRIPT = `
const form = document.getElementById("form");
const optionOf = (q, v) => q.options[v.charCodeAt(0) - 65];
const recOf = (q) => String.fromCharCode(65 + q.options.findIndex((o) => o.recommended));
function showExample(q, v) {
  const box = form.querySelector('[data-q="' + q.id + '"] .pv');
  if (!box) return;
  const o = optionOf(q, v);
  box.querySelector(".lbl").textContent = "Example for " + v + ". " + o.label;
  box.querySelector("pre").textContent = o.example;
}
function pickedValue(q) { const p = form.querySelector('input[name="' + q.id + '"]:checked'); return p && p.value; }
function answered(q) {
  const v = pickedValue(q);
  return v === "other" ? form.querySelector('[data-q="' + q.id + '"] .other input[type=text]').value.trim() !== "" : Boolean(v);
}
function refresh() {
  form.querySelectorAll(".opt").forEach((l) => l.classList.toggle("picked", l.querySelector("input[type=radio]").checked));
  const left = SPEC.questions.filter((q) => !answered(q)).length;
  document.getElementById("count").innerHTML = left ? "<b>" + left + "</b> of " + SPEC.questions.length + " questions need an answer" : "<b>All " + SPEC.questions.length + "</b> answered";
  document.getElementById("copy").disabled = left > 0;
  document.getElementById("send").disabled = left > 0;
}
SPEC.questions.forEach((q) => {
  showExample(q, recOf(q));
  form.querySelectorAll('[data-q="' + q.id + '"] .opt').forEach((label) => {
    const v = label.querySelector("input[type=radio]").value;
    label.addEventListener("mouseenter", () => { if (v !== "other") showExample(q, v); });
    label.addEventListener("mouseleave", () => { const p = pickedValue(q); showExample(q, p && p !== "other" ? p : recOf(q)); });
  });
});
form.addEventListener("input", (e) => { if (e.target.matches(".other input[type=text]")) refresh(); });
form.addEventListener("change", (e) => {
  refresh();
  const q = SPEC.questions.find((x) => x.id === e.target.name);
  if (!q) return;
  if (e.target.value === "other") e.target.closest(".opt").querySelector("input[type=text]").focus();
  else showExample(q, e.target.value);
});
document.getElementById("pickrec").onclick = () => {
  SPEC.questions.forEach((q) => { form.querySelector('input[name="' + q.id + '"][value="' + recOf(q) + '"]').checked = true; showExample(q, recOf(q)); });
  refresh();
};
function answerText() {
  const lines = ['Answers to "' + SPEC.title + '":'];
  SPEC.questions.forEach((q, i) => {
    const section = form.querySelector('[data-q="' + q.id + '"]');
    const v = pickedValue(q);
    const answer = v === "other" ? "Something else: " + (section.querySelector(".other input[type=text]").value.trim()) : v + ". " + optionOf(q, v).label;
    lines.push((i + 1) + ". " + q.chip + ": " + answer);
    const comment = section.querySelector("textarea").value.trim();
    if (comment) lines.push("   Comment: " + comment);
  });
  return lines.join("\\n");
}
document.getElementById("copy").onclick = async () => {
  const text = answerText();
  const pre = document.getElementById("outpre");
  const note = document.getElementById("outnote");
  pre.textContent = text;
  document.getElementById("out").classList.add("on");
  let copied = false;
  try { await navigator.clipboard.writeText(text); copied = true; } catch {
    const range = document.createRange();
    range.selectNodeContents(pre);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    copied = document.execCommand("copy");
  }
  note.textContent = copied ? "On your clipboard. Paste it in the chat:" : "Copy this text and paste it in the chat:";
};
let threadKey = "";
async function loadThread() {
  const res = await fetch("api/thread", { cache: "no-store" });
  const data = res.ok ? await res.json() : null;
  if (!data || data.live !== true || !Array.isArray(data.messages)) throw new Error("no live thread");
  return data;
}
function showThread(data) {
  const key = JSON.stringify([data.messages.length, data.seen]);
  if (key === threadKey) return;
  threadKey = key;
  const list = document.getElementById("msgs");
  const el = (tag, cls, text) => { const n = document.createElement(tag); n.className = cls; n.textContent = text; return n; };
  if (data.messages.length === 0) return list.replaceChildren(el("p", "empty", "No messages yet. Send your answers, or ask the agent a question."));
  list.replaceChildren(...data.messages.map((m) => {
    const row = el("div", "msg " + m.from + " " + m.kind, "");
    const time = new Date(m.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    const meta = el("div", "meta", (m.from === "user" ? "You" : "Agent") + (m.kind === "answers" ? ", answers" : "") + " at " + time);
    if (m.from === "user" && m.index < data.seen) meta.append(el("span", "seen", "Seen"));
    row.append(meta, el("div", "body", m.text));
    return row;
  }));
  list.scrollTop = list.scrollHeight;
}
async function poll() { try { showThread(await loadThread()); } catch {} }
async function send(kind, text) {
  const note = document.getElementById("chatnote");
  note.textContent = "";
  try {
    const res = await fetch("api/send", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind, text }) });
    if (!res.ok) throw new Error();
  } catch {
    note.textContent = "Could not reach the agent. Try again, or use Copy answers and paste in the chat.";
    return false;
  }
  await poll();
  return true;
}
async function startLive() {
  if (location.protocol === "file:") return;
  try { showThread(await loadThread()); } catch { return; }
  const box = document.getElementById("chatbox");
  const chatsend = document.getElementById("chatsend");
  const sendChat = async () => {
    const text = box.value.trim();
    if (!text || chatsend.disabled) return;
    chatsend.disabled = true;
    if (await send("chat", text)) box.value = "";
    chatsend.disabled = false;
    box.focus();
  };
  chatsend.onclick = sendChat;
  box.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendChat(); } });
  const sendAnswers = document.getElementById("send");
  sendAnswers.onclick = async () => {
    sendAnswers.disabled = true;
    if (await send("answers", answerText())) document.getElementById("thread").scrollIntoView({ behavior: "smooth", block: "nearest" });
    refresh();
  };
  document.getElementById("thread").hidden = false;
  sendAnswers.hidden = false;
  document.getElementById("copy").classList.add("ghost");
  setInterval(() => { if (!document.hidden) poll(); }, 2000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) poll(); });
}
refresh();
startLive();
`;

export function route(method, pathname) {
  let path;
  try { path = decodeURIComponent(pathname); } catch { return { type: "bad-request" }; }
  const parts = path.split("/");
  if (!path.startsWith("/") || parts.some((p) => p === ".." || p.includes("\\") || p.includes("\0"))) return { type: "forbidden" };
  const segments = parts.filter((p) => p !== "" && p !== ".");
  const api = { thread: "GET", send: "POST" }[segments.at(-1)];
  if (api && segments.at(-2) === "api") {
    return method === api ? { type: segments.at(-1), dir: segments.slice(0, -2) } : { type: "method-not-allowed", allow: api };
  }
  if (method !== "GET" && method !== "HEAD") return { type: "method-not-allowed", allow: "GET, HEAD" };
  return { type: "static", segments, trailingSlash: parts.at(-1) === "" || parts.at(-1) === "." };
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const BRACKETED_HOST = /^(\[[^\]]+\])(:\d+)?$/;

export function hostAllowed(host, allowHosts = []) {
  if (typeof host !== "string" || host === "") return false;
  const bracketed = BRACKETED_HOST.exec(host);
  if (host.startsWith("[") && !bracketed) return false;
  const name = (bracketed?.[1] ?? host.replace(/:\d*$/, "")).toLowerCase();
  return LOCAL_HOSTS.has(name) || name.endsWith(".ts.net") || allowHosts.includes(name);
}

export function sendRefusal(headers) {
  const mediaType = String(headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
  if (mediaType !== "application/json") return { status: 415, error: "content-type must be application/json" };
  const scheme = String(headers["x-forwarded-proto"] ?? "http").split(",")[0].trim().toLowerCase();
  const origin = headers.origin;
  if (origin !== undefined && origin.toLowerCase() !== `${scheme}://${String(headers.host).toLowerCase()}`) return { status: 403, error: "cross-origin send refused" };
  const site = headers["sec-fetch-site"];
  if (site !== undefined && site !== "same-origin") return { status: 403, error: "cross-site send refused" };
  return null;
}

const KINDS = new Set(["answers", "chat"]);

export function parseSend(body, { id, at }) {
  let value;
  try { value = JSON.parse(body); } catch { return { error: "body must be JSON" }; }
  if (!KINDS.has(value?.kind)) return { error: "kind must be answers or chat" };
  if (typeof value.text !== "string" || value.text.trim() === "") return { error: "text must be a non-empty string" };
  return { message: { id, at, from: "user", kind: value.kind, text: value.text.trim() } };
}

const completeLines = (text) => text.slice(0, text.lastIndexOf("\n") + 1).split("\n").filter((line) => line !== "");
const parseLines = (text) => completeLines(text).map((line) => { try { return JSON.parse(line); } catch { return null; } });

export function mergeThread(inboxText, outboxText) {
  const inbox = parseLines(inboxText).map((m, index) => m && { ...m, index }).filter(Boolean);
  const outbox = parseLines(outboxText).filter(Boolean);
  return [...inbox, ...outbox].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

export function unseen(inboxText, seenCount) {
  const lines = completeLines(inboxText);
  const messages = lines.slice(seenCount).map((line) => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean);
  return { messages, seen: Math.max(seenCount, lines.length) };
}

const shellQuote = (value) => `'${String(value).replace(/'/g, "'\\''")}'`;

export const heredocDelimiter = () => `DECISION_PAGE_${randomBytes(4).toString("hex")}`;

export function formatForAgent(messages, { script, dir, delimiter }) {
  const count = messages.length === 1 ? "1 new message" : `${messages.length} new messages`;
  const blocks = messages.map((m) => `[${m.kind}] ${m.at}\n${m.text}`);
  const node = `node ${shellQuote(script)}`;
  return `${count} from the user on the decision page ${dir}:\n\n${blocks.join("\n\n")}\n\n` +
    `Act on answers, or reply to chat on the page. Send the reply on stdin with a quoted heredoc:\n` +
    `${node} reply ${shellQuote(dir)} <<'${delimiter}'\n<text>\n${delimiter}\n` +
    `Then run ${node} wait ${shellQuote(dir)} again, in the background, to hear the next message.\n`;
}

const TYPES = {
  ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8",
  ".jsonl": "application/x-ndjson; charset=utf-8", ".txt": "text/plain; charset=utf-8", ".md": "text/markdown; charset=utf-8",
  ".csv": "text/csv; charset=utf-8", ".tsv": "text/tab-separated-values; charset=utf-8", ".xml": "application/xml; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
  ".webp": "image/webp", ".avif": "image/avif", ".ico": "image/x-icon", ".pdf": "application/pdf", ".wasm": "application/wasm",
  ".mp4": "video/mp4", ".webm": "video/webm", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".woff": "font/woff", ".woff2": "font/woff2",
};
const contentType = (file) => TYPES[extname(file).toLowerCase()] ?? "application/octet-stream";
const SEND_LIMIT = 64 * 1024;
const readText = (file) => { try { return readFileSync(file, "utf8"); } catch (error) { if (error.code === "ENOENT") return ""; throw error; } };
const MARKER = ".decision-page.json";
const THREAD_FILES = ["inbox.jsonl", "outbox.jsonl", "seen"];
const isDecision = (dir) => existsSync(join(dir, MARKER));
const statOf = (file) => { try { return statSync(file); } catch { return null; } };
const seenOf = (dir) => Number.parseInt(readText(join(dir, "seen")), 10) || 0;
const appendLine = (file, message) => appendFileSync(file, `${JSON.stringify(message)}\n`);

function sendJson(res, status, value) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(value));
}

function sendStatic(req, res, root, { segments, trailingSlash }, search) {
  const file = join(root, ...segments);
  const stat = statOf(file);
  if (stat?.isDirectory() && !trailingSlash) {
    res.writeHead(301, { location: `${encodeURIComponent(segments.at(-1))}/${search}` });
    return res.end();
  }
  const target = stat?.isDirectory() ? join(file, "index.html") : file;
  const targetStat = stat?.isDirectory() ? statOf(target) : stat;
  if (targetStat?.isFile()) {
    const fd = openSync(target, "r");
    try {
      res.writeHead(200, { "content-type": contentType(target), "content-length": fstatSync(fd).size, "cache-control": "no-cache" });
    } catch (error) {
      closeSync(fd);
      throw error;
    }
    if (req.method === "HEAD") {
      closeSync(fd);
      return res.end();
    }
    return pipeline(createReadStream(null, { fd }), res, () => {});
  }
  if (stat?.isDirectory()) {
    const entries = readdirSync(file, { withFileTypes: true }).map((e) => (e.isDirectory() ? [`${e.name}/`, `${encodeURIComponent(e.name)}/`] : [e.name, encodeURIComponent(e.name)]));
    const items = entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([name, href]) => `<li><a href="${esc(href)}">${esc(name)}</a></li>`).join("");
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" });
    return res.end(req.method === "HEAD" ? undefined : `<!doctype html><meta charset="utf-8"><title>${esc(segments.join("/") || "/")}</title><ul>${items}</ul>\n`);
  }
  res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
  res.end("not found\n");
}

function handle(req, res, root, allowHosts) {
  const fail = (status, error) => sendJson(res, status, { error });
  if (!hostAllowed(req.headers.host, allowHosts)) return fail(421, "host not allowed; serve it with --allow-host <name>");
  const query = req.url.indexOf("?");
  const pathname = query === -1 ? req.url : req.url.slice(0, query);
  const search = query === -1 ? "" : req.url.slice(query);
  const action = route(req.method, pathname);
  const dir = action.dir && join(root, ...action.dir);
  if (action.type === "bad-request") return fail(400, "bad path");
  if (action.type === "forbidden") return fail(403, "path leaves the root");
  if (action.type === "method-not-allowed") { res.setHeader("allow", action.allow); return fail(405, "method not allowed"); }
  if (action.type === "thread" && isDecision(dir)) {
    const messages = mergeThread(readText(join(dir, "inbox.jsonl")), readText(join(dir, "outbox.jsonl")));
    return sendJson(res, 200, { live: true, messages, seen: seenOf(dir) });
  }
  if (action.type === "thread") return sendStatic(req, res, root, { segments: [...action.dir, "api", "thread"], trailingSlash: false }, "");
  if (action.type === "static") return sendStatic(req, res, root, action, search);
  const refusal = sendRefusal(req.headers);
  if (refusal) return fail(refusal.status, refusal.error);
  if (!isDecision(dir)) return fail(404, "not a decision page");
  const chunks = [];
  let size = 0;
  req.on("data", (chunk) => {
    size += chunk.length;
    if (size <= SEND_LIMIT) chunks.push(chunk);
  });
  req.on("end", () => guarded(res, () => {
    if (size > SEND_LIMIT) return fail(413, "body over 64 KB");
    const parsed = parseSend(Buffer.concat(chunks).toString("utf8"), { id: randomUUID(), at: new Date().toISOString() });
    if (parsed.error) return fail(400, parsed.error);
    appendLine(join(dir, "inbox.jsonl"), parsed.message);
    sendJson(res, 200, { id: parsed.message.id });
  }));
  return undefined;
}

function guarded(res, work) {
  try {
    work();
  } catch (error) {
    console.error(`decision-page: request failed: ${error.message}`);
    if (res.headersSent) res.destroy();
    else sendJson(res, 500, { error: "server error" });
  }
}

const SCRIPT_PATH = fileURLToPath(import.meta.url);

function decisionDir(dir) {
  if (dir && isDecision(dir)) return resolve(dir);
  console.error(`decision-page: ${dir ?? "<dir>"} is not a rendered decision page (no ${MARKER})`);
  return null;
}

const SERVE_FLAGS = new Set(["--port", "--host", "--allow-host"]);

export function parseServeArgs(args) {
  const [root, ...rest] = args;
  const options = { root, port: 18090, host: "127.0.0.1", allowHosts: [] };
  if (!root || root.startsWith("--")) return { error: "serve needs a root folder" };
  for (let i = 0; i < rest.length; i += 2) {
    const [name, value] = [rest[i], rest[i + 1]];
    if (!SERVE_FLAGS.has(name)) return { error: `unknown option ${name}` };
    if (value === undefined || value.startsWith("--")) return { error: `${name} needs a value` };
    if (name === "--port") options.port = Number(value);
    if (name === "--host") options.host = value;
    if (name === "--allow-host") options.allowHosts.push(value.toLowerCase());
  }
  if (!Number.isInteger(options.port) || options.port < 0 || options.port > 65535) return { error: "--port must be 0-65535" };
  return { options };
}

function serve(args) {
  const { options, error } = parseServeArgs(args);
  if (error || !statOf(options.root)?.isDirectory()) {
    console.error(`decision-page: ${error ?? `${options.root} is not a folder`}`);
    console.error("usage: decision-page.mjs serve <root> [--port 18090] [--host 127.0.0.1] [--allow-host <name>]...");
    return 2;
  }
  const { port, host, allowHosts } = options;
  const root = resolve(options.root);
  const server = createServer((req, res) => guarded(res, () => handle(req, res, root, allowHosts)));
  server.on("error", (error) => { console.error(`decision-page: cannot serve: ${error.message}`); process.exitCode = 2; });
  server.listen(port, host, () => console.log(`serving ${root} at http://${host}:${server.address().port}/`));
  return undefined;
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
};

const holdsLock = (file) => readText(file).trim() === String(process.pid);

function takeLock(file) {
  const temp = `${file}.${process.pid}`;
  writeFileSync(temp, `${process.pid}\n`);
  try {
    for (;;) {
      try {
        linkSync(temp, file);
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
      }
      if (holdsLock(file)) return null;
      const holder = Number.parseInt(readText(file), 10);
      if (Number.isInteger(holder) && holder > 0 && alive(holder)) return holder;
      rmSync(file, { force: true });
    }
  } finally {
    rmSync(temp, { force: true });
  }
}

async function wait(args) {
  const dir = decisionDir(args[0]);
  if (!dir) return 2;
  const lock = join(dir, "wait.lock");
  const holder = takeLock(lock);
  if (holder !== null) {
    console.error(`decision-page: another wait (pid ${holder}) already listens on ${dir}; stop it first`);
    return 2;
  }
  process.on("exit", () => { if (holdsLock(lock)) rmSync(lock, { force: true }); });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => process.exit(128 + os.constants.signals[signal]));
  for (;;) {
    const { messages, seen } = unseen(readText(join(dir, "inbox.jsonl")), seenOf(dir));
    if (messages.length > 0) {
      if (!holdsLock(lock)) {
        console.error(`decision-page: another wait took over ${dir}; this one stops without reading the new messages`);
        return 2;
      }
      process.stdout.write(formatForAgent(messages, { script: SCRIPT_PATH, dir, delimiter: heredocDelimiter() }));
      writeFileSync(join(dir, "seen"), `${seen}\n`);
      return 0;
    }
    await new Promise((done) => setTimeout(done, 500));
  }
}

function reply(args) {
  const dir = decisionDir(args[0]);
  if (!dir) return 2;
  const text = (args.length > 1 ? args.slice(1).join(" ") : readFileSync(0, "utf8")).trim();
  if (text === "") {
    console.error("usage: decision-page.mjs reply <dir> [text], with the text in arguments or on stdin");
    return 2;
  }
  appendLine(join(dir, "outbox.jsonl"), { id: randomUUID(), at: new Date().toISOString(), from: "agent", kind: "chat", text });
  return 0;
}

function previousTitle(marker) {
  try {
    return JSON.parse(readFileSync(marker, "utf8")).title;
  } catch {
    return undefined;
  }
}

function render(argv) {
  const [specPath, outDir] = argv;
  if (!specPath || !outDir) {
    console.error("usage: decision-page.mjs <spec.json> <out-dir> | serve <root> | wait <dir> | reply <dir> [text]");
    return 2;
  }
  let raw;
  let spec;
  try {
    raw = readFileSync(specPath, "utf8");
    spec = JSON.parse(raw);
  } catch (error) {
    console.error(`decision-page: cannot read ${specPath}: ${error.message}`);
    return 2;
  }
  const errors = checkSpec(spec);
  if (errors.length > 0) {
    for (const error of errors) console.error(`decision-page: ${error}`);
    return 1;
  }
  const file = join(resolve(outDir), "index.html");
  try {
    mkdirSync(outDir, { recursive: true });
    if (previousTitle(join(outDir, MARKER)) !== spec.title) for (const name of THREAD_FILES) rmSync(join(outDir, name), { force: true });
    writeFileSync(file, renderPage(spec));
    writeFileSync(join(outDir, MARKER), raw);
  } catch (error) {
    console.error(`decision-page: cannot write ${outDir}: ${error.message}`);
    return 2;
  }
  console.log(file);
  return 0;
}

const COMMANDS = { serve, wait, reply };

async function main(argv) {
  const command = COMMANDS[argv[0]];
  return command ? command(argv.slice(1)) : render(argv);
}

if (process.argv[1] && resolve(process.argv[1]) === SCRIPT_PATH) {
  const code = await main(process.argv.slice(2));
  if (code !== undefined) process.exitCode = code;
}
