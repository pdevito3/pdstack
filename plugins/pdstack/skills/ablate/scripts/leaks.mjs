#!/usr/bin/env node
//   node leaks.mjs <clone-root> <transcript.jsonl>
//
// Prints the skills and plugins the session loaded, then each tool use that
// names an absolute path outside the clone. Exits 1 when it finds one.
import { readFileSync, realpathSync } from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { toolUses } from "./text-inventory.mjs";

const SYSTEM = /^\/(dev|usr|bin|sbin|opt|etc|System|Library)(\/|$)/;
const ABSOLUTE = /(?:^|[\s'"=])((?:\/|~\/)[\w.@+-][\w./@+-]*)/g;

// macOS writes the same temp folder as /var/... and /private/var/....
const canonical = (path) => path.replace(/^\/private\//, "/").replace(/\/+$/, "");

function absolutePaths(input) {
  const paths = [input?.file_path, input?.path].filter((value) => typeof value === "string" && value.startsWith("/"));
  if (typeof input?.command === "string") for (const [, path] of input.command.matchAll(ABSOLUTE)) paths.push(path);
  return paths;
}

export function leaks(jsonl, cloneRoot) {
  const root = canonical(cloneRoot);
  const found = [];
  for (const { name, input } of toolUses(jsonl)) {
    for (const path of absolutePaths(input)) {
      const inside = canonical(path) === root || canonical(path).startsWith(`${root}/`);
      if (!inside && !SYSTEM.test(path)) found.push(`${name}\t${path}`);
    }
  }
  return found;
}

export function loaded(jsonl) {
  for (const raw of jsonl.split("\n")) {
    try {
      const record = JSON.parse(raw);
      if (record?.type === "system" && record.subtype === "init") return { skills: record.skills ?? [], plugins: (record.plugins ?? []).map((plugin) => plugin.name) };
    } catch {}
  }
  return null;
}

function main() {
  const [cloneRoot, transcript] = process.argv.slice(2);
  if (!cloneRoot || !transcript) {
    console.error("usage: node leaks.mjs <clone-root> <transcript.jsonl>");
    process.exit(2);
  }
  const jsonl = readFileSync(transcript, "utf8");
  const init = loaded(jsonl);
  console.log(init ? `skills\t${init.skills.join(",")}\nplugins\t${init.plugins.join(",")}` : "init\tmissing: record with --output-format stream-json --verbose");
  const found = leaks(jsonl, realpathSync(cloneRoot));
  for (const line of found) console.log(`outside\t${line}`);
  if (found.length) process.exit(1);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main();
