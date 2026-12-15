#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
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
<div class="bar"><span class="count" id="count"></span><button type="button" class="ghost" id="pickrec">Pick recommended</button><button type="button" id="copy" disabled>Copy answers</button></div>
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
@media (max-width:720px){.opts{grid-template-columns:1fr}.list{border-right:0;border-bottom:1px solid var(--line)}.bar{flex-wrap:wrap}.bar .count{width:100%}.bar button,.bar button.ghost{flex:1;margin-left:0}}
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
document.getElementById("copy").onclick = async () => {
  const lines = ['Answers to "' + SPEC.title + '":'];
  SPEC.questions.forEach((q, i) => {
    const section = form.querySelector('[data-q="' + q.id + '"]');
    const v = pickedValue(q);
    const answer = v === "other" ? "Something else: " + (section.querySelector(".other input[type=text]").value.trim()) : v + ". " + optionOf(q, v).label;
    lines.push((i + 1) + ". " + q.chip + ": " + answer);
    const comment = section.querySelector("textarea").value.trim();
    if (comment) lines.push("   Comment: " + comment);
  });
  const text = lines.join("\\n");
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
refresh();
`;

function main(argv) {
  const [specPath, outDir] = argv;
  if (!specPath || !outDir) {
    console.error("usage: decision-page.mjs <spec.json> <out-dir>");
    return 2;
  }
  let spec;
  try {
    spec = JSON.parse(readFileSync(specPath, "utf8"));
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
    writeFileSync(file, renderPage(spec));
  } catch (error) {
    console.error(`decision-page: cannot write ${outDir}: ${error.message}`);
    return 2;
  }
  console.log(file);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
