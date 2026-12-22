#!/usr/bin/env node
// Resolves the forge that hosts a repository. The `forge` key of the project
// config .agents/pdstack.json wins, then the `forge` key of the user config
// ~/.agents/pdstack.json, then the server of the origin remote, then github.
// Usage: node config.mjs --print   prints `<type> <host> [<owner>/<repo>]`
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { SCHEMA_PATH, validate } from "../../skills/setup-pdstack/scripts/check-config.mjs";

const DEFAULT_HOST = { github: "github.com", forgejo: "codeberg.org" };

// An http(s) host keeps its port, because the forge's web API listens there.
// An ssh host drops it, because the ssh port is not the web port.
export function parseRemote(url) {
  let host, path;
  let ssh = true;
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
    ssh = parsed.protocol.includes("ssh");
  }
  const parts = path.replace(/\.git\/?$/, "").split("/").filter(Boolean);
  if (!host || parts.length < 2) return undefined;
  return { host: host.toLowerCase(), owner: parts.at(-2), repo: parts.at(-1), ssh };
}

const bare = (host) => host.replace(/:\d+$/, "");

const KNOWN_TYPE = { "github.com": "github", "codeberg.org": "forgejo" };

function detectType({ host, alias = "" }) {
  const names = `${host} ${alias}`;
  if (/gitlab/.test(host)) {
    throw Object.assign(new Error(`origin is on ${host}, a GitLab host, and forge supports only GitHub and Forgejo`), {
      hints: [
        "Keep issues in the local markdown tracker (setup-pdstack's issue-tracker-local.md template), and open merge requests and read CI in GitLab itself",
        ...(bare(host) === "gitlab.com" ? [] : [`If ${host} runs GitHub Enterprise or Forgejo, add {"forge":{"type":"github","host":"${host}"}} or {"forge":{"type":"forgejo","host":"${host}"}} to .agents/pdstack.json`]),
      ],
    });
  }
  const type = KNOWN_TYPE[bare(host)] ?? (/forgejo|gitea/.test(names) ? "forgejo" : undefined);
  return type ? { type } : { type: "github", guessed: true };
}

// gh maps these ssh servers to github.com (go-gh pkg/ssh and its host normalizer).
const sshServer = (host) => (host === "github.com" || host.endsWith(".github.com") ? "github.com" : host);

const IP = /^(\d+\.){3}\d+$|:/;

// An ssh HostName that is an IP address says nothing about the forge, so the
// remote keeps the name the user wrote.
function resolveSshHost(remote, sshHosts) {
  const server = sshServer(sshHosts[remote.host]?.toLowerCase() ?? remote.host);
  const host = IP.test(server) ? sshServer(remote.host) : server;
  return host === remote.host ? remote : { ...remote, host, alias: remote.host };
}

// projectCfg and globalCfg are parsed pdstack.json objects or undefined,
// remotes is a list of remote URLs, origin first, and sshHosts maps an ssh
// remote host to the hostname `ssh -G` gives for it.
export function resolveForge(projectCfg, globalCfg, remotes, sshHosts = {}) {
  const parsed = remotes.map(parseRemote).find(Boolean);
  const remote = parsed?.ssh ? resolveSshHost(parsed, sshHosts) : parsed;
  const known = remote && KNOWN_TYPE[bare(remote.host)];
  const retypes = (config) => config?.forge && !config.forge.host && known && config.forge.type !== known;
  if (retypes(projectCfg)) {
    throw new Error(
      `.agents/pdstack.json: forge.type ${projectCfg.forge.type} has no host, and origin is on ${remote.host}, a ${known} host. Add forge.host with the ${projectCfg.forge.type} server, or remove the forge key`,
    );
  }
  const forge = projectCfg?.forge ?? (retypes(globalCfg) ? undefined : globalCfg?.forge) ?? (remote ? detectType(remote) : { type: "github" });
  const host = (forge.host ?? remote?.host ?? DEFAULT_HOST[forge.type]).toLowerCase();
  const onRemote = [remote?.host, remote?.alias].some((name) => name && bare(name) === bare(host));
  return { type: forge.type, host, ...(onRemote && { owner: remote.owner, repo: remote.repo }), ...(forge.guessed && { guessed: true }) };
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

// An ssh remote host can be a Host alias in the ssh config. Only ssh knows
// the server it names.
export function sshHostsFor(url) {
  const remote = parseRemote(url);
  if (!remote?.ssh) return {};
  const config = spawnSync("ssh", ["-G", "--", remote.host], { encoding: "utf8", timeout: 5000 }).stdout ?? "";
  return { [remote.host]: /^hostname (\S+)$/m.exec(config)?.[1] };
}

function originRemotes(cwd) {
  const origin = git(cwd, ["remote", "get-url", "origin"]);
  return origin ? [[origin], sshHostsFor(origin)] : [[], {}];
}

export function loadForge(cwd = process.cwd(), home = homedir()) {
  const root = git(cwd, ["rev-parse", "--show-toplevel"]) ?? cwd;
  return resolveForge(readConfig(join(root, ".agents", "pdstack.json")), readConfig(join(home, ".agents", "pdstack.json")), ...originRemotes(cwd));
}

export function detectForge(cwd = process.cwd()) {
  return resolveForge(undefined, undefined, ...originRemotes(cwd));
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
