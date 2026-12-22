#!/usr/bin/env node
// Usage:
//   node write-config.mjs --detect
//   node write-config.mjs [--worktree-home <path>] [--stack-packs <a,b>] [--forge <type>] [--forge-host <host>]
//   node write-config.mjs --user --forge <type> [--forge-host <host>]
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { detectForge } from "../../../scripts/forge/config.mjs";
import { SCHEMA_PATH, validate } from "./check-config.mjs";

const KEY_ORDER = ["worktreeHome", "stackPacks", "planPath", "forensicsDir", "forge"];
const PACK_ORDER = ["dotnet", "react", "ios"];

function restatesConfirmedDetection(forge, detected) {
  return detected !== undefined && !detected.guessed && forge.type === detected.type && (forge.host === undefined || forge.host.toLowerCase() === detected.host);
}

export function projectConfig(current, choices, { repo, detected }) {
  const pick = (key) => choices[key] ?? current[key];
  const packs = PACK_ORDER.filter((pack) => pick("stackPacks")?.includes(pack));
  const forge = pick("forge");
  const values = {
    worktreeHome: pick("worktreeHome") === `../${repo}-worktrees` ? undefined : pick("worktreeHome"),
    stackPacks: packs.length ? packs : undefined,
    planPath: current.planPath,
    forensicsDir: current.forensicsDir,
    forge: forge && !restatesConfirmedDetection(forge, detected) ? forge : undefined,
  };
  return Object.fromEntries(KEY_ORDER.filter((key) => values[key] !== undefined).map((key) => [key, values[key]]));
}

export const configText = (config) => `${JSON.stringify(config, null, 2)}\n`;

function usage(message) {
  return Object.assign(new Error(message), { code: "USAGE" });
}

function readJson(file) {
  if (!existsSync(file)) return undefined;
  return JSON.parse(readFileSync(file, "utf8").replace(/^﻿/, ""));
}

function repoRoot(cwd) {
  try {
    return execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    throw new Error("not inside a git repository, so there is no project config to write");
  }
}

function write(file, shown, config, existed) {
  const problems = validate(config, JSON.parse(readFileSync(SCHEMA_PATH, "utf8")));
  if (problems.length) throw new Error(`config invalid: ${problems.join("; ")}`);
  if (!existed && Object.keys(config).length === 0) return `no key differs from its default, so ${shown} is not made`;
  const text = configText(config);
  if (existed && readFileSync(file, "utf8") === text) return `unchanged ${shown}`;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return `wrote ${shown}`;
}

// detectForge refuses an origin that forge does not support, such as GitLab,
// which leaves the other keys still worth writing.
function detectedOrNone(root) {
  try {
    return detectForge(root);
  } catch {
    return undefined;
  }
}

export function main(argv, { cwd = process.cwd(), home = homedir() } = {}) {
  const { values } = parseArgs({
    args: argv,
    options: {
      detect: { type: "boolean" },
      user: { type: "boolean" },
      "worktree-home": { type: "string" },
      "stack-packs": { type: "string" },
      forge: { type: "string" },
      "forge-host": { type: "string" },
    },
    strict: true,
  });
  if (values.detect) {
    const configured = readJson(join(repoRoot(cwd), ".agents", "pdstack.json"))?.forge;
    if (configured) return `${configured.type} ${configured.host ?? detectForge(cwd).host} (configured: the forge key of .agents/pdstack.json)`;
    const detected = detectForge(cwd);
    return `${detected.type} ${detected.host}${detected.guessed ? " (guessed: the host names no forge, so forge takes it for GitHub Enterprise)" : ""}`;
  }
  if (values["forge-host"] && !values.forge) throw usage("--forge-host needs --forge");
  if (values.user) {
    if (!values.forge || values["worktree-home"] || values["stack-packs"] !== undefined) throw usage("--user writes only the forge key: pass --forge <type> and no other key");
    const file = join(home, ".agents", "pdstack.json");
    const current = readJson(file);
    const forge = { type: values.forge, ...(values["forge-host"] && { host: values["forge-host"] }) };
    return write(file, "~/.agents/pdstack.json", { ...current, forge }, current !== undefined);
  }
  const root = repoRoot(cwd);
  const file = join(root, ".agents", "pdstack.json");
  const current = readJson(file);
  const detected = detectedOrNone(root);
  if (values.forge && !values["forge-host"] && !detected) throw usage("this origin has no detected forge, so --forge needs --forge-host");
  const choices = {
    worktreeHome: values["worktree-home"],
    stackPacks: values["stack-packs"]?.split(",").filter(Boolean),
    forge: values.forge && { type: values.forge, host: (values["forge-host"] ?? detected.host).toLowerCase() },
  };
  return write(file, ".agents/pdstack.json", projectConfig(current ?? {}, choices, { repo: basename(root), detected }), current !== undefined);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    console.log(main(process.argv.slice(2)));
  } catch (error) {
    console.error(`error: ${error.message}`);
    process.exit(error.code === "USAGE" || error.code?.startsWith("ERR_PARSE_ARGS") ? 2 : 1);
  }
}
