#!/usr/bin/env node
// Points Codex at the pdstack model sheet. Sets the top-level
// developer_instructions string in <codex-home>/config.toml to name
// <codex-home>/pdstack-models.md, and keeps every other key, table, and line.
// Prints `config.toml updated: <path>` or `config.toml unchanged: <path>`, or
// `config.toml not changed: <reason>` and exits 1.
// Usage: node codex-sheet-pointer.mjs [codex-home]   (default: $CODEX_HOME or ~/.codex)
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const KEY = "developer_instructions";
const PREFIX = "On Codex, the pdstack model sheet is ";

export function pointerText(sheet) {
  return `${PREFIX}${sheet}. Read it for every pdstack role. A pdstack-models.md include in AGENTS.md, such as @~/.claude/pdstack-models.md, is the Claude Code sheet; ignore it on Codex.`;
}

const newline = (text, i) => (text[i] === "\n" ? 1 : text[i] === "\r" && text[i + 1] === "\n" ? 2 : 0);
const skipBlanks = (text, i) => {
  while (text[i] === " " || text[i] === "\t") i++;
  return i;
};
const skipComment = (text, i) => {
  if (text[i] !== "#") return i;
  while (i < text.length && !newline(text, i)) i++;
  return i;
};

const ESCAPES = { b: "\b", t: "\t", n: "\n", f: "\f", r: "\r", e: "\x1b", '"': '"', "\\": "\\" };
const HEX = { x: /[0-9A-Fa-f]{2}/y, u: /[0-9A-Fa-f]{4}/y, U: /[0-9A-Fa-f]{8}/y };
const BARE = /[A-Za-z0-9_-]+/y;
const match = (pattern, text, i) => {
  pattern.lastIndex = i;
  return pattern.exec(text)?.[0];
};

// Reads the TOML string at text[i] and returns its decoded value and end.
function readString(text, i) {
  const quote = text[i];
  const multi = text.startsWith(quote.repeat(3), i);
  i += multi ? 3 : 1;
  if (multi) i += newline(text, i);
  let value = "";
  while (i < text.length) {
    const c = text[i];
    if (c === quote && (!multi || text.startsWith(quote.repeat(3), i))) {
      if (!multi) return { value, end: i + 1 };
      let run = 3;
      while (text[i + run] === quote) run++;
      if (run > 5) throw new Error("config.toml has a string with too many closing quotes");
      return { value: value + quote.repeat(run - 3), end: i + run };
    }
    const eol = newline(text, i);
    if (eol) {
      if (!multi) break;
      value += "\n";
      i += eol;
    } else if (c === "\\" && quote === '"') {
      const next = text[i + 1];
      let j = i + 1;
      while (multi && (text[j] === " " || text[j] === "\t")) j++;
      if (multi && newline(text, j)) {
        while (text[j] === " " || text[j] === "\t" || newline(text, j)) j += newline(text, j) || 1;
        i = j;
      } else if (Object.hasOwn(ESCAPES, next)) {
        value += ESCAPES[next];
        i += 2;
      } else if (Object.hasOwn(HEX, next) && match(HEX[next], text, i + 2)) {
        const hex = match(HEX[next], text, i + 2);
        value += String.fromCodePoint(parseInt(hex, 16));
        i += 2 + hex.length;
      } else {
        throw new Error("config.toml has a string with an invalid escape");
      }
    } else {
      value += c;
      i++;
    }
  }
  throw new Error("config.toml has an unterminated string");
}

// Returns the end of the value at text[i], and its decoded value when it is a string.
function readValue(text, i) {
  if (text[i] === '"' || text[i] === "'") return readString(text, i);
  if (text[i] !== "[" && text[i] !== "{") {
    const start = i;
    while (i < text.length && text[i] !== "#" && !newline(text, i)) i++;
    while (i > start && (text[i - 1] === " " || text[i - 1] === "\t")) i--;
    if (i === start) throw new Error("config.toml has a key with no value");
    return { end: i };
  }
  let depth = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '"' || c === "'") i = readString(text, i).end;
    else if (c === "#") i = skipComment(text, i);
    else {
      if (c === "[" || c === "{") depth++;
      if (c === "]" || c === "}") depth--;
      i++;
      if (depth === 0) return { end: i };
    }
  }
  throw new Error("config.toml has an unterminated array or inline table");
}

// The statements before the first table header: each with its key segments,
// its span from key start to value end, its value, and the start of the next line.
function topLevel(text) {
  const start = text.startsWith("﻿") ? 1 : 0;
  const statements = [];
  let i = start;
  while (i < text.length) {
    i = skipComment(text, skipBlanks(text, i));
    if (newline(text, i)) {
      i += newline(text, i);
      continue;
    }
    if (i >= text.length || text[i] === "[") break;
    const from = i;
    const keys = [];
    for (;;) {
      if (text[i] === '"' || text[i] === "'") {
        const key = readString(text, i);
        keys.push(key.value);
        i = key.end;
      } else {
        const bare = match(BARE, text, i);
        if (!bare) throw new Error("config.toml has a line that is not a key, a table, or a comment");
        keys.push(bare);
        i += bare.length;
      }
      i = skipBlanks(text, i);
      if (text[i] !== ".") break;
      i = skipBlanks(text, i + 1);
    }
    if (text[i] !== "=") throw new Error("config.toml has a key with no value");
    const value = readValue(text, skipBlanks(text, i + 1));
    i = skipComment(text, skipBlanks(text, value.end));
    if (i < text.length && !newline(text, i)) throw new Error("config.toml has text after a value");
    statements.push({ keys, from, to: value.end, value: value.value, next: i + newline(text, i) });
    i += newline(text, i);
  }
  return { start, statements };
}

const quoteBasic = (value) =>
  `"${value.replace(/[\\"\u0000-\u001f\u007f]/g, (c) => ({ "\\": "\\\\", '"': '\\"', "\n": "\\n", "\t": "\\t", "\r": "\\r" })[c] ?? `\\u${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}`)}"`;

// Returns config.toml text whose top-level developer_instructions names the sheet.
export function setPointer(text, sheet) {
  const pointer = pointerText(sheet);
  const { start, statements } = topLevel(text);
  const own = statements.filter((statement) => statement.keys[0] === KEY);
  if (own.some((statement) => statement.keys.length > 1)) throw new Error(`top-level ${KEY} is a table, not a string`);
  if (own.length > 1) throw new Error(`top-level ${KEY} is set more than once`);
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const line = `${KEY} = ${quoteBasic(pointer)}`;
  if (!own.length) {
    const at = statements.length ? statements.at(-1).next : start;
    const before = text.slice(0, at);
    const gap = statements.length && !before.endsWith("\n") ? eol : "";
    return before + gap + line + eol + text.slice(at);
  }
  const [found] = own;
  if (found.value === undefined) throw new Error(`top-level ${KEY} is not a string`);
  let placed = false;
  const lines = [];
  for (const existing of found.value.split("\n")) {
    if (!existing.startsWith(PREFIX)) lines.push(existing);
    else if (!placed) {
      lines.push(pointer);
      placed = true;
    }
  }
  const value = placed ? lines.join("\n") : found.value ? `${found.value}\n\n${pointer}` : pointer;
  if (value === found.value) return text;
  return text.slice(0, found.from) + `${KEY} = ${quoteBasic(value)}` + text.slice(found.to);
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const home = resolve(process.argv[2] || process.env.CODEX_HOME || join(homedir(), ".codex"));
  const config = join(home, "config.toml");
  try {
    const text = existsSync(config) ? readFileSync(config, "utf8") : "";
    const next = setPointer(text, join(home, "pdstack-models.md"));
    if (next === text) console.log(`config.toml unchanged: ${config}`);
    else {
      writeFileSync(config, next);
      console.log(`config.toml updated: ${config}`);
    }
  } catch (error) {
    console.log(`config.toml not changed: ${error.message}`);
    process.exit(1);
  }
}
