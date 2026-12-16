#!/usr/bin/env node
import { readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { createGithubAdapter } from "./adapters/github.mjs";
import { loadForge } from "./config.mjs";
import { ForgeError, VERBS, exitCodeFor, invoke, parseCommand, render, rootHelp, withRepo } from "./core.mjs";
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

function home(config) {
  const bin = fileURLToPath(import.meta.url).replace(homedir(), "~");
  const groups = [...new Set(Object.keys(VERBS).map((v) => v.split(" ")[0]))];
  return renderOutput(
    [
      encode({
        bin: `node ${bin}`,
        description: "Runs PR, issue, and repository operations on the forge that hosts this checkout",
        forge: {
          type: config.type,
          host: config.host,
          origin: config.owner ? `${config.owner}/${config.repo}` : "none",
          repo: "picked by the forge CLI from gh repo set-default and the remotes; --repo pins one",
        },
        capabilities: ADAPTERS[config.type] ? openForge(config).capabilities : "none: no adapter for this forge yet",
      }),
    ],
    ["forge pr list", ...groups.map((g) => `forge ${g} --help`)],
  );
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
  if (argv.length === 0) return home(config());
  if (argv.length === 1 && argv[0] === "--help") return rootHelp();
  const command = parseCommand(argv);
  if (command.help) return command.help;
  const adapter = openForge(withRepo(config(), command.repo));
  const args = readBody(command.args);
  return render(command.verb, await invoke(adapter, command.verb, args), args, command.output);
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
    process.stdout.write(`${await main(process.argv.slice(2))}\n`);
  } catch (caught) {
    const error = caught instanceof ForgeError ? caught : new ForgeError("INTERNAL", caught.message, ["forge --help"]);
    process.stdout.write(`${renderError(error, { json: process.argv.includes("--json") })}\n`);
    process.exitCode = exitCodeFor(error);
  }
}
