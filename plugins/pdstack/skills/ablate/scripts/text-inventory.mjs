#!/usr/bin/env node
//   node text-inventory.mjs [transcript.jsonl...]
//
// Run it from the repo root. A transcript is a Claude Code session file or
// `--output-format stream-json` output. Output is TSV: path, bytes, opened.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";

const AGENT_TEXT = [
  /(^|\/)(AGENTS|CLAUDE|GEMINI|CONTEXT|GLOSSARY)\.md$/,
  /(^|\/)\.(cursorrules|windsurfrules)$/,
  /(^|\/)\.cursor\/rules\//,
  /(^|\/)\.(claude|agents)\/.*\.md$/,
  /(^|\/)\.github\/(copilot-instructions|instructions\/.*\.instructions)\.md$/,
  /(^|\/)skills\/.*\.md$/,
  /(^|\/)docs\/.*\.md$/,
  /^[^/]+\.md$/,
];
const GENERATED = /(^|\/)CHANGELOG\.md$/;

export function isAgentText(path) {
  return !GENERATED.test(path) && AGENT_TEXT.some((pattern) => pattern.test(path));
}

export function toolUses(jsonl) {
  const uses = [];
  for (const raw of jsonl.split("\n")) {
    let record;
    try {
      record = JSON.parse(raw);
    } catch {
      continue;
    }
    if (record?.type !== "assistant" || !Array.isArray(record.message?.content)) continue;
    for (const block of record.message.content) if (block?.type === "tool_use") uses.push(block);
  }
  return uses;
}

function readsRepoPathInAnyClone(filePath, path) {
  return typeof filePath === "string" && (filePath === path || filePath.endsWith(`/${path}`));
}

function namesPath(command, path) {
  const escaped = path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return typeof command === "string" && new RegExp(`(^|[\\s'"=/])${escaped}($|[\\s'":;|&)])`).test(command);
}

// Claude Code loads a nested CLAUDE.md when the agent works in its folder.
function entersFolder(input, path) {
  const folder = path.slice(0, -"CLAUDE.md".length);
  return [input?.file_path, input?.path, input?.command].some((value) => typeof value === "string" && value.includes(folder));
}

export function opensIn(jsonl, paths) {
  const opened = new Set();
  for (const { name, input } of toolUses(jsonl)) {
    for (const path of paths) {
      const read = name === "Read" && readsRepoPathInAnyClone(input?.file_path, path);
      const shell = name === "Bash" && namesPath(input?.command, path);
      const nested = path.endsWith("/CLAUDE.md") && entersFolder(input, path);
      const skill = name === "Skill" && typeof input?.skill === "string" && path.endsWith(`/${input.skill.split(":").pop()}/SKILL.md`);
      if (read || shell || skill || nested) opened.add(path);
    }
  }
  return opened;
}

export function inventory(files, transcripts) {
  const paths = files.map((file) => file.path);
  const opens = transcripts.map((jsonl) => opensIn(jsonl, paths));
  return files.map(({ path, bytes }) => ({
    path,
    bytes,
    opened: path === "CLAUDE.md" ? "always" : `${opens.filter((set) => set.has(path)).length}/${transcripts.length}`,
  }));
}

function main() {
  const transcripts = process.argv.slice(2);
  const tracked = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0").filter(Boolean);
  const files = tracked.filter((path) => isAgentText(path) && existsSync(path)).map((path) => ({ path, bytes: statSync(path).size }));
  const rows = inventory(files, transcripts.map((file) => readFileSync(file, "utf8")));
  const header = transcripts.length ? "path\tbytes\topened" : "path\tbytes";
  console.log(header);
  for (const row of rows.sort((a, b) => b.bytes - a.bytes)) {
    console.log(transcripts.length ? `${row.path}\t${row.bytes}\t${row.opened}` : `${row.path}\t${row.bytes}`);
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main();
