#!/usr/bin/env node
import { readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createGithubAdapter } from "./adapters/github.mjs";
import { loadForge } from "./config.mjs";
import { ForgeError, VERBS, exitCodeFor, invoke, parseCommand, pinHint, render, rootHelp, textFieldsShowingDifferentOrigin, withRepo } from "./core.mjs";
import { encode, renderError, renderOutput } from "./output.mjs";

export { invoke } from "./core.mjs";

const ADAPTERS = { github: createGithubAdapter };

export function openForge(config = loadForge()) {
  const create = ADAPTERS[config.type];
  if (!create) {
    throw new ForgeError("UNSUPPORTED", `no ${config.type} adapter yet, so forge cannot reach ${config.host}`, [
      "Use the forge's web UI for this step",
      'Or set "forge": { "type": "github" } in .agents/pdstack.json when the repository is on GitHub',
    ]);
  }
  return create(config);
}

async function home(config, output) {
  const bin = fileURLToPath(import.meta.url).replace(homedir(), "~");
  const groups = [...new Set(Object.keys(VERBS).map((v) => v.split(" ")[0]))];
  const adapter = ADAPTERS[config.type] ? openForge(config) : undefined;
  const target = adapter && (await invoke(adapter, "repo view"));
  const view = {
    bin: `node ${bin}`,
    description: "Runs PR, issue, and repository operations on the forge that hosts this checkout",
    forge: { type: config.type, host: config.pinned?.host ?? config.host },
    capabilities: adapter ? adapter.capabilities : "none: no adapter for this forge yet",
  };
  const hints = [...(target ? [pinHint(target)] : []), "forge pr list", ...groups.map((g) => `forge ${g} --help`)];
  if (output.json) return JSON.stringify({ ...view, forge: { ...view.forge, repo: target?.repo ?? null, origin: target?.origin ?? null }, help: hints }, null, 2);
  const { defaultBranch, ...where } = target ? textFieldsShowingDifferentOrigin(target) : {};
  return renderOutput([encode({ ...view, forge: { ...view.forge, ...where } })], hints);
}

function homeOptions(argv) {
  try {
    return parseArgs({ args: argv, options: { json: { type: "boolean" }, repo: { type: "string" } }, strict: true }).values;
  } catch (error) {
    throw new ForgeError("USAGE", error.message.split("\n")[0], ["Put --repo and --json after the verb, as in forge pr list --repo <owner/name>", "Bare forge takes only [--repo <owner/name>] [--json]"]);
  }
}

function readBody(args) {
  if (args.bodyFile === undefined) return args;
  const { bodyFile, ...rest } = args;
  try {
    return { ...rest, body: readFileSync(bodyFile === "-" ? 0 : bodyFile, "utf8") };
  } catch (error) {
    throw new ForgeError("USAGE", `cannot read --body-file ${bodyFile}: ${error.code ?? error.message}`, ["Check the path, or pass --body-file - to read the body from stdin"]);
  }
}

function config() {
  try {
    return loadForge();
  } catch (error) {
    throw new ForgeError("CONFIG", error.message, ["Fix the forge key in .agents/pdstack.json or ~/.agents/pdstack.json"]);
  }
}

async function main(argv) {
  if (argv.length === 1 && argv[0] === "--help") return rootHelp();
  if (argv.length === 0 || ["--json", "--repo"].some((flag) => argv[0].startsWith(flag))) {
    const options = homeOptions(argv);
    return home(withRepo(config(), options.repo), { json: Boolean(options.json) });
  }
  const command = parseCommand(argv);
  if (command.help) return command.help;
  const adapter = openForge(withRepo(config(), command.repo));
  if (VERBS[command.verb].passthrough) {
    process.exitCode = (await invoke(adapter, command.verb, command.args)).exitCode;
    return null;
  }
  const args = readBody(command.args);
  return render(command.verb, await invoke(adapter, command.verb, args), args, command.output);
}

// The watch-pr and ship-pr scripts run their verb on the forge that hosts the checkout. Errors go to
// stderr, because stdout carries the verb's JSON.
export async function runPassthrough(verb, argv) {
  try {
    return (await invoke(openForge(config()), verb, { argv })).exitCode;
  } catch (caught) {
    if (!(caught instanceof ForgeError)) throw caught;
    process.stderr.write(`${renderError(caught)}\n`);
    return exitCodeFor(caught);
  }
}

// node may set argv[1] to a non-file (`node -e ... arg`), and realpathSync throws on it.
function invokedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return fileURLToPath(import.meta.url) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  try {
    const output = await main(process.argv.slice(2));
    if (output !== null) process.stdout.write(`${output}\n`);
  } catch (caught) {
    const error = caught instanceof ForgeError ? caught : new ForgeError("INTERNAL", caught.message, ["forge --help"]);
    process.stdout.write(`${renderError(error, { json: process.argv.includes("--json") })}\n`);
    process.exitCode = exitCodeFor(error);
  }
}
