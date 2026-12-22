import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import { listFiles } from "./provenance.mjs";

export function parseFrontmatter(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text);
  if (!match) return null;
  const fields = {};
  let key = null;
  for (const line of match[1].split(/\r?\n/)) {
    const pair = /^([A-Za-z][\w-]*):\s?(.*)$/.exec(line);
    if (pair) {
      key = pair[1];
      fields[key] = pair[2].trim();
    } else if (key && /^\s+\S/.test(line)) {
      fields[key] = `${fields[key]} ${line.trim()}`.trim();
    } else if (line.trim() !== "") {
      return null;
    }
  }
  return fields;
}

function skillDirs(root) {
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(root, entry.name));
}

function agentNames(agentsDir) {
  if (!existsSync(agentsDir)) return [];
  return readdirSync(agentsDir)
    .filter((name) => name.endsWith(".md"))
    .map((name) => parseFrontmatter(readFileSync(join(agentsDir, name), "utf8"))?.name ?? basename(name, ".md"));
}

export function lintSkills(repoRoot) {
  const errors = [];
  const pluginRoot = join(repoRoot, "plugins/pdstack");
  const dirs = [...skillDirs(join(pluginRoot, "skills")), ...skillDirs(join(repoRoot, ".agents/skills"))];
  const names = new Set();

  for (const dir of dirs) {
    const file = join(dir, "SKILL.md");
    const shown = file.slice(repoRoot.length + 1).split("\\").join("/");
    if (!existsSync(file)) {
      errors.push(`${shown}: missing`);
      continue;
    }
    const fields = parseFrontmatter(readFileSync(file, "utf8"));
    if (!fields) {
      errors.push(`${shown}: invalid frontmatter`);
      continue;
    }
    if (!fields.name) errors.push(`${shown}: name is required`);
    if (!fields.description) errors.push(`${shown}: description is required`);
    if (fields.name && fields.name !== basename(dir)) errors.push(`${shown}: name ${fields.name} does not match folder ${basename(dir)}`);
    if (fields["disable-model-invocation"] === "true" && fields["user-invocable"] === "false") errors.push(`${shown}: a skill that only the user can call must not be hidden`);
    names.add(basename(dir));
  }

  const known = new Set([...names, ...agentNames(join(pluginRoot, "agents"))]);
  for (const rel of listFiles(pluginRoot).filter((path) => path.endsWith(".md"))) {
    const text = readFileSync(join(pluginRoot, rel), "utf8");
    for (const [, name] of text.matchAll(/(?<![\w/.-])pdstack:([a-z0-9][a-z0-9-]*)/g)) {
      if (!known.has(name)) errors.push(`plugins/pdstack/${rel}: pdstack:${name} names no skill or agent`);
    }
    for (const [ref] of text.matchAll(/(?<![\w/.-])pstack:[a-z0-9][a-z0-9-]*/g)) {
      errors.push(`plugins/pdstack/${rel}: ${ref} uses the old namespace`);
    }
  }
  return errors;
}

export function checkVersions(repoRoot) {
  const read = (path) => JSON.parse(readFileSync(join(repoRoot, path), "utf8"));
  const plugin = read("plugins/pdstack/.claude-plugin/plugin.json");
  const codex = read("plugins/pdstack/.codex-plugin/plugin.json");
  const entry = read(".claude-plugin/marketplace.json").plugins.find((p) => p.name === "pdstack");
  if (!entry) return ["marketplace.json: no pdstack plugin entry"];
  const errors = [];
  if (entry.version !== plugin.version) errors.push(`version mismatch: plugin.json ${plugin.version}, marketplace.json ${entry.version}`);
  if (codex.version !== plugin.version) errors.push(`version mismatch: plugin.json ${plugin.version}, .codex-plugin/plugin.json ${codex.version}`);
  return errors;
}

const FORGE_BIN = "node <plugin>/scripts/forge/forge.mjs";
const FORGE_COMMANDS = [
  [/(?<![\w./-])gh(?![\w-])/, "gh"],
  [/(?<![\w./-])glab(?![\w-])/, "glab"],
  [/(?<![\w./-])origin pr(?=\s)/, "origin pr"],
];

function proseFiles(repoRoot) {
  const under = (dir) => listFiles(join(repoRoot, dir)).filter((rel) => rel.endsWith(".md")).map((rel) => `${dir}/${rel}`);
  return [...under("plugins/pdstack"), ...under(".agents/skills"), ...under("docs/agents"), ...under("adapters")].filter((path) => !path.startsWith("plugins/pdstack/scripts/forge/"));
}

export function lintForgeProse(repoRoot) {
  const errors = [];
  for (const path of proseFiles(repoRoot)) {
    const lines = readFileSync(join(repoRoot, path), "utf8").split("\n");
    lines.forEach((line, i) => {
      for (const [pattern, name] of FORGE_COMMANDS) {
        if (pattern.test(line)) errors.push(`${path}:${i + 1}: names ${name}; use a forge verb (${FORGE_BIN} --help)`);
      }
    });
    if (lines.some((line) => /`forge (pr|issue|repo)\b/.test(line)) && !lines.some((line) => line.includes(FORGE_BIN))) {
      errors.push(`${path}: uses forge verbs but never says that forge means ${FORGE_BIN}`);
    }
  }
  return errors;
}

const SCRIPT_PATH = /(?<![\w<>/.$}-])(?:(?:\.{1,2}\/)+|(?:plugins\/pdstack\/)?(?=(?:skills|scripts|hooks|agents)\/))[^\s`"'()]*[^\s`"'().,;:]/g;
const NODE_BEFORE = /(?<![\w-])node(?:\s+-[^\s`"']+)*\s+["']?$/;
const COMMAND_START = /(?:^|[;&|]|\$)\s*["']?$/;
const RUN_VERB = /\b(?:run|execute|invoke)\b/i;
const SCRIPT_FILE = /(?:^|\/)[^/.]+(?:\.(?:mjs|cjs|js|ts|sh|py))?$/;

function namesPluginFile(repoRoot, file, script) {
  const plugin = join(repoRoot, "plugins/pdstack");
  const skill = /^plugins\/pdstack\/skills\/[^/]+/.exec(file)?.[0];
  const bare = script.replace(/^(?:\.{1,2}\/)*(?:plugins\/pdstack\/)?/, "");
  return [join(plugin, bare), join(repoRoot, dirname(file), script), ...(skill ? [join(repoRoot, skill, bare)] : [])]
    .some((candidate) => candidate.startsWith(plugin + sep) && statSync(candidate, { throwIfNoEntry: false })?.isFile());
}

function sentenceBefore(line, start) {
  return line.slice(line.lastIndexOf(". ", start) + 1, start);
}

function runsScript(line, index, fenced) {
  const prefix = line.slice(0, index);
  return NODE_BEFORE.test(prefix) || (fenced && COMMAND_START.test(prefix)) || RUN_VERB.test(sentenceBefore(line, index));
}

export function lintScriptPaths(repoRoot) {
  const errors = [];
  for (const path of proseFiles(repoRoot).filter((path) => path.startsWith("plugins/pdstack/"))) {
    let fenced = false;
    readFileSync(join(repoRoot, path), "utf8").split("\n").forEach((line, i) => {
      if (/^\s*(```|~~~)/.test(line)) {
        fenced = !fenced;
        return;
      }
      for (const match of line.matchAll(SCRIPT_PATH)) {
        const [script] = match;
        if (runsScript(line, match.index, fenced) && SCRIPT_FILE.test(script) && namesPluginFile(repoRoot, path, script)) {
          errors.push(`${path}:${i + 1}: ${script} is relative to no folder; name it, as in node <this skill's folder>/scripts/<script>`);
        }
      }
    });
  }
  return errors;
}
