#!/usr/bin/env node
import { readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { readHookEvent } from "./read-event.mjs";

const CLEANUP = join(resolve(import.meta.dirname, ".."), "skills", "pdmode", "scripts", "post-merge-cleanup.mjs");
const PREFIXES = new Set(["!", "{", "if", "then", "elif", "else", "while", "until", "do", "time", "command", "env", "exec", "nohup"]);
const ASSIGNMENT = /^[A-Za-z_]\w*=/;

function closingParen(command, from) {
  let depth = 1;
  for (let i = from; i < command.length; i++) {
    if (command[i] === "(") depth++;
    else if (command[i] === ")" && --depth === 0) return i;
  }
  return command.length;
}

function simpleCommands(command) {
  const commands = [[]];
  const heredocs = [];
  const substitutions = [];
  let word = null;
  let target = null;
  const endWord = () => {
    if (word === null) return;
    if (target === "<<" || target === "<<-") heredocs.push({ delimiter: word, tabs: target === "<<-" });
    else if (target === null) commands.at(-1).push(word);
    target = null;
    word = null;
  };
  const endCommand = () => {
    endWord();
    if (commands.at(-1).length) commands.push([]);
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (c === "\n") {
      endCommand();
      for (const { delimiter, tabs } of heredocs.splice(0)) {
        while (i < command.length) {
          const end = command.indexOf("\n", i + 1);
          const line = command.slice(i + 1, end === -1 ? command.length : end);
          i = end === -1 ? command.length : end;
          if ((tabs ? line.replace(/^\t+/, "") : line) === delimiter) break;
        }
      }
    } else if (c === " " || c === "\t") endWord();
    else if (c === "#" && word === null) while (i + 1 < command.length && command[i + 1] !== "\n") i++;
    else if (";&|()".includes(c)) endCommand();
    else if (c === "<" || c === ">") {
      if (word !== null && /^\d+$/.test(word)) word = null;
      else endWord();
      if (command.startsWith("<<", i) && command[i + 2] !== "<") {
        target = command[i + 2] === "-" ? "<<-" : "<<";
        i += target.length - 1;
      } else {
        while ("<>&|".includes(command[i + 1] ?? " ")) i++;
        target = "file";
      }
    } else if (c === "'") {
      const end = command.indexOf("'", i + 1);
      word = (word ?? "") + command.slice(i + 1, end === -1 ? command.length : end);
      i = end === -1 ? command.length : end;
    } else if (c === '"') {
      word ??= "";
      for (i++; i < command.length && command[i] !== '"'; i++) {
        if (command.startsWith("$(", i)) {
          const end = closingParen(command, i + 2);
          substitutions.push(command.slice(i + 2, end));
          word += command.slice(i, end + 1);
          i = end;
          continue;
        }
        if (command[i] === "\\" && '"\\$`'.includes(command[i + 1] ?? " ")) i++;
        word += command[i];
      }
    } else if (c === "\\") {
      if (command[i + 1] !== "\n") word = (word ?? "") + (command[i + 1] ?? "");
      i++;
    } else word = (word ?? "") + c;
  }
  endWord();
  return [...commands, ...substitutions.flatMap(simpleCommands)];
}

const FORGE_SCRIPT = /(^|\/)forge(\.mjs)?$/;
// forge prints an error block when it refuses a merge, such as on a head that moved.
const FORGE_REFUSED = /^error: .*\ncode: [A-Z_]+$/m;

// The arguments after `gh pr merge`, `forge pr merge`, or `forge pr auto`, where forge may be
// the forge.mjs script run by node.
function mergeArgs(words, start) {
  if (words[start] === "gh" && words[start + 1] === "pr" && words[start + 2] === "merge") return { forge: false, args: words.slice(start + 3) };
  const verb = words[start] === "forge" ? start + 1 : words[start] === "node" && FORGE_SCRIPT.test(words[start + 1] ?? "") ? start + 2 : -1;
  if (verb < 0 || words[verb] !== "pr" || !["merge", "auto"].includes(words[verb + 1])) return null;
  return { forge: true, args: words.slice(verb + 2) };
}

function findMerge(command) {
  for (const words of simpleCommands(command)) {
    const start = words.findIndex((word) => !PREFIXES.has(word) && !ASSIGNMENT.test(word));
    const merge = mergeArgs(words, start);
    if (!merge || merge.args.some((word) => word === "--help" || word === "-h")) continue;
    return { forge: merge.forge, pr: merge.args.find((word) => /^\d+$/.test(word)) };
  }
  return null;
}

// Claude Code sends the Bash result as { stdout, stderr }, and Codex as one string.
function toolOutput(response) {
  if (typeof response === "string") return response;
  return [response?.stdout, response?.stderr].filter((part) => typeof part === "string").join("\n");
}

export function reminder(event) {
  const command = event?.tool_input?.command;
  if (event?.tool_name !== "Bash" || typeof command !== "string") return null;
  const merge = findMerge(command);
  if (!merge || (merge.forge && FORGE_REFUSED.test(toolOutput(event.tool_response)))) return null;
  return [
    "pdstack plugin hook (PostToolUse): a PR merge command ran.",
    `pdstack's post-merge rule: once the PR reads merged, the agent that merged it runs \`node "${CLEANUP}" ${merge.pr ?? "<pr>"}\` in the repository itself.`,
    "It clears a held item only when no work is lost, such as switching a clean primary checkout to trunk, and reruns the script.",
    "It reports each other held item to the user with its reason, and never deletes or discards work to clear one.",
  ].join(" ");
}

// Codex sends PostToolUse for failed calls too, and only its rollout records the exit code.
export function toolCallFailed(event, transcriptJsonl) {
  const id = event?.tool_use_id;
  if (typeof id !== "string") return false;
  for (const line of transcriptJsonl.split("\n")) {
    if (!line.includes(id)) continue;
    let item;
    try {
      item = JSON.parse(line).payload?.item;
    } catch {
      continue;
    }
    if (item?.id === id && typeof item.exit_code === "number") return item.exit_code !== 0;
  }
  return false;
}

// node leaves argv[1] unresolved and may set it to a non-file (`node -e ... arg`).
function invokedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return fileURLToPath(import.meta.url) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  const event = await readHookEvent();
  const text = reminder(event);
  let transcript = "";
  if (text) {
    try {
      transcript = readFileSync(event.transcript_path, "utf8");
    } catch {}
  }
  if (text && !toolCallFailed(event, transcript)) console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: text } }));
}
