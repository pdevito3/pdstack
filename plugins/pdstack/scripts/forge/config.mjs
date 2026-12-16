#!/usr/bin/env node
// Resolves the forge that hosts a repository. The `forge` key of the project
// config .agents/pdstack.json wins, then the `forge` key of the user config
// ~/.agents/pdstack.json, then the host of the origin remote, then github.
// Usage: node config.mjs --print   prints `<type> <host> [<owner>/<repo>]`
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { SCHEMA_PATH, validate } from "../../skills/setup-pdstack/scripts/check-config.mjs";

const DEFAULT_HOST = { github: "github.com", forgejo: "codeberg.org" };

// An http(s) host keeps its port, because the forge's web API listens there.
// An ssh host drops it, because the ssh port is not the web port.
function parseRemote(url) {
  let host, path;
  const scp = /^(?:[^@/]+@)?([^:/]+):(?!\/)(.+)$/.exec(url);
  if (scp) [, host, path] = scp;
  else {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      return undefined;
    }
    host = parsed.protocol.startsWith("http") ? parsed.host : parsed.hostname;
    path = parsed.pathname;
  }
  const parts = path.replace(/\.git\/?$/, "").split("/").filter(Boolean);
  if (!host || parts.length < 2) return undefined;
  return { host: host.toLowerCase(), owner: parts.at(-2), repo: parts.at(-1) };
}

const bare = (host) => host.replace(/:\d+$/, "");

const detectType = (host) => (host === "codeberg.org" || /forgejo|gitea/.test(host) ? "forgejo" : "github");

// projectCfg and globalCfg are parsed pdstack.json objects or undefined, and
// remotes is a list of remote URLs, origin first.
export function resolveForge(projectCfg, globalCfg, remotes) {
  const remote = remotes.map(parseRemote).find(Boolean);
  const forge = projectCfg?.forge ?? globalCfg?.forge ?? { type: remote ? detectType(remote.host) : "github" };
  const host = (forge.host ?? remote?.host ?? DEFAULT_HOST[forge.type]).toLowerCase();
  if (!remote || bare(remote.host) !== bare(host)) return { type: forge.type, host };
  return { type: forge.type, host, owner: remote.owner, repo: remote.repo };
}

const forgeSchema = JSON.parse(readFileSync(SCHEMA_PATH, "utf8")).properties.forge;

// Returns the parsed config, or undefined when the file or its `forge` key is
// absent. Throws when the file is not JSON or its `forge` key breaks the schema.
function readConfig(file) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
  let config;
  try {
    config = JSON.parse(text.replace(/^﻿/, ""));
  } catch (error) {
    throw new Error(`${file} is not JSON (${error.message})`);
  }
  if (config?.forge === undefined) return undefined;
  const problems = validate(config.forge, forgeSchema, "forge");
  if (problems.length) throw new Error(`${file}: ${problems.join("; ")}`);
  return config;
}

function git(cwd, args) {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return undefined;
  }
}

export function loadForge(cwd = process.cwd(), home = homedir()) {
  const root = git(cwd, ["rev-parse", "--show-toplevel"]) ?? cwd;
  const origin = git(cwd, ["remote", "get-url", "origin"]);
  return resolveForge(
    readConfig(join(root, ".agents", "pdstack.json")),
    readConfig(join(home, ".agents", "pdstack.json")),
    origin ? [origin] : [],
  );
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv.slice(2).join(" ") !== "--print") {
    console.error("usage: node config.mjs --print");
    process.exit(2);
  }
  try {
    const forge = loadForge();
    console.log([forge.type, forge.host, forge.owner && `${forge.owner}/${forge.repo}`].filter(Boolean).join(" "));
  } catch (error) {
    console.error(`error: ${error.message}`);
    process.exit(1);
  }
}
