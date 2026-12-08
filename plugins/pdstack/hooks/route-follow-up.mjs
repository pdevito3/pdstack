#!/usr/bin/env node
import { readFileSync, realpathSync } from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";

const LOADED_MARKERS = [
  // Claude Code skill load: "Base directory for this skill: .../skills/pdstack\n".
  /Base directory for this skill: [^"]*?skills(?:\/|\\\\)pdstack\\n/,
  // Codex `$pdstack` mention: a user message that opens "<skill>\n<name>...</name>\n<path>.../skills/pdstack/SKILL.md</path>".
  /<skill>\\n<name>[^<"]*<\/name>\\n<path>[^<"]*?skills(?:\/|\\\\)pdstack(?:\/|\\\\)SKILL\.md<\/path>/,
  // Codex model read: a parsed_cmd entry {"type":"read",...,"path":".../skills/pdstack/SKILL.md"}.
  /"type":"read",(?:"\w+":"(?:[^"\\]|\\.)*",)*"path":"(?:[^"\\]|\\.)*?skills(?:\/|\\\\)pdstack(?:\/|\\\\)SKILL\.md"/,
];

// A slash command on Claude Code or a `$skill` mention on Codex calls its own skill.
const SKILL_INVOCATION = /^(?:\/|\$[a-z][\w:-]*(?:\s|$))/;

export const REMINDER = [
  "pdstack is active in this session.",
  "Match this request to a playbook in pdstack's Playbooks section before you act, as for the first request.",
  "When it fits a different playbook from the current one, open that playbook and copy its steps into the todolist.",
  "A merge, a cleanup, or a fix to an open PR is a request too.",
].join(" ");

export function shouldRemind(prompt, transcriptJsonl) {
  if (typeof prompt !== "string" || SKILL_INVOCATION.test(prompt.trimStart())) return false;
  return LOADED_MARKERS.some((marker) => marker.test(transcriptJsonl));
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
  const event = JSON.parse(readFileSync(0, "utf8") || "{}");
  let transcript = "";
  try {
    transcript = readFileSync(event.transcript_path, "utf8");
  } catch {}
  if (shouldRemind(event.prompt, transcript)) console.log(REMINDER);
}
