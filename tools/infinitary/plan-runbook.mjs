import { posix } from "node:path";
import { parseFrontmatter } from "../lib/skills.mjs";

// Infinitary's admission rules, read from infinitary-labs/infinitary-apps:
// src/core/runbooks/runbookFiles.ts, src/shared/runbooks.ts, src/core/plugins/pluginSource.ts,
// src/core/axi/appToolRegistry.ts, src/core/session/projectResources.ts, src/core/plugins/pluginInstaller.ts,
// src/shared/personal/manifest.ts, src/shared/surfaces.ts, and the ids in resources/runbooks/*/runbook.json.
const GUIDANCE_EXTENSIONS = new Set([".md", ".txt", ".json", ".html", ".css", ".svg", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".bmp"]);
const SECTION_EXTENSIONS = new Set([".md", ".txt", ".json"]);
export const FILE_CAP = 400;
export const BYTES_CAP = 8 * 1024 * 1024;
const RUNBOOK_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ADDED_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const ADDED_ID_MAX = 48;
const TAKEN_IDS = new Set([
  "architecture", "batches", "bring-secrets", "care", "casual-projects", "computer-cleanup",
  "delivery", "feedback", "formal-verification", "from-firstmate", "heartbeat", "lessons",
  "naming", "outside-work-items", "programs", "pull-comments", "sequences", "testing",
  "activity", "now", "knowledge", "automation", "batches-panel",
]);
const SKILL_NAME = /^[a-zA-Z0-9_-]+$/;
// A skill's agents/openai.yaml is Codex metadata (hides a principle leaf from Codex), which Infinitary does not read.
const CODEX_METADATA = /(^|\/)agents\/openai\.yaml$/;
const isString = (value) => typeof value === "string";
const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const listOf = (test) => (value) => Array.isArray(value) && value.every(test);
const SELECTOR_FIELDS = {
  kind: listOf(isString),
  place: listOf((value) => value === "project" || value === "personal"),
  delivery: listOf(isString),
  care: listOf(isString),
  backend: listOf(isString),
  project: listOf(isString),
  sideEffect: listOf((value) => typeof value === "boolean"),
  reader: listOf((value) => typeof value === "boolean"),
};
const SECTION_FIELDS = {
  file: isString,
  when: isObject,
};
const MANIFEST_FIELDS = {
  id: isString,
  name: isString,
  description: isString,
  author: isString,
  version: isString,
  firstmate: isString,
  crew: (value) => isObject(value) || listOf(isObject)(value),
  skills: isString,
  projects: listOf(isString),
  startsOff: (value) => value === true,
};
const APP_TOOLS = new Set([
  "report", "note_progress", "file_followup", "start_program", "tasks",
  "emit_card", "close_card", "reply", "revise_required_action",
  "prepare_change", "open_change", "check_change", "show_merge_card",
  "github_read", "github_write", "read_workflow", "download_artifact",
  "knowledge", "record_knowledge", "lint_panel", "place_panel", "capture_panel",
]);
const TOOL_PLACEHOLDER = /\{\{tool:([a-z][a-z0-9_]*)\}\}/g;
const LINK = /(!?\[[^\]]*\]\()([^)\s]+)/g;
const CODE = /```[\s\S]*?```|`[^`\n]*`/g;

const decode = (bytes) => new TextDecoder().decode(bytes);
const encode = (text) => new TextEncoder().encode(text);
const isText = (entry) => posix.extname(entry.out).toLowerCase() === ".md";
const inCode = (text) => {
  const ranges = [...text.matchAll(CODE)].map((match) => [match.index, match.index + match[0].length]);
  return (offset) => ranges.some(([start, end]) => offset >= start && offset < end);
};
const linksOf = (text) => {
  const isCode = inCode(text);
  return [...text.matchAll(LINK)].filter((match) => !isCode(match.index));
};
const sectionsOf = (manifest) => [manifest.crew ?? []].flat();
const sectionFiles = (manifest) => [manifest.firstmate, ...sectionsOf(manifest).map((section) => section?.file)].filter((file) => file !== undefined);

function decodePath(path) {
  try {
    return decodeURI(path);
  } catch {
    return path;
  }
}

function localTarget(target) {
  if (target.startsWith("#") || /^[a-z][a-z0-9+.-]*:/i.test(target)) return null;
  const hash = target.indexOf("#");
  return { path: decodePath(hash === -1 ? target : target.slice(0, hash)), anchor: hash === -1 ? "" : target.slice(hash) };
}

function rewriteLinks(text, from, out, outOf) {
  const isCode = inCode(text);
  return text.replace(LINK, (match, opening, target, offset) => {
    const local = localTarget(target);
    if (isCode(offset) || !local || local.path.startsWith("/")) return match;
    const mapped = outOf.get(posix.join(posix.dirname(from), local.path));
    return mapped ? `${opening}${encodeURI(posix.relative(posix.dirname(out), mapped))}${local.anchor}` : match;
  });
}

function assemble({ files, config, version }) {
  const { skills: _, ...declared } = config.manifest;
  const manifest = { ...declared, version, ...(Object.keys(config.skills).length ? { skills: "skills" } : {}) };
  const entries = [];
  const missing = [];
  for (const file of new Set(sectionFiles(manifest))) {
    if (typeof file !== "string") continue;
    const from = posix.join(config.sectionsFrom, file);
    const source = files.find((candidate) => candidate.path === from);
    if (source) entries.push({ out: file, from, kind: source.kind, bytes: source.bytes });
    else missing.push(`section ${file}: no file at ${from}`);
  }
  for (const [name, dirs] of Object.entries(config.skills)) {
    for (const dir of dirs) {
      const inside = files.filter((file) => file.path.startsWith(`${dir}/`) && !CODEX_METADATA.test(file.path));
      if (inside.length === 0) missing.push(`skill ${name}: no files under ${dir}`);
      for (const file of inside) entries.push({ out: posix.join("skills", name, file.path.slice(dir.length + 1)), from: file.path, kind: file.kind, bytes: file.bytes });
    }
  }
  const outOf = new Map(entries.map((entry) => [entry.from, entry.out]));
  const linked = entries.map((entry) => (entry.kind === "file" && isText(entry) ? { ...entry, bytes: encode(rewriteLinks(decode(entry.bytes), entry.from, entry.out, outOf)) } : entry));
  const runbookJson = { out: "runbook.json", from: null, kind: "file", bytes: encode(`${JSON.stringify(manifest, null, 2)}\n`) };
  return { manifest, skillNames: Object.keys(config.skills), missing, entries: [runbookJson, ...linked] };
}

const textOf = (plan, out) => {
  const entry = plan.entries.find((candidate) => candidate.out === out && candidate.kind === "file");
  return entry ? decode(entry.bytes) : null;
};

export const ADMISSION_RULES = [
  {
    id: "source",
    rule: "Every section and skill the config names has source files in the repo.",
    check: (plan) => plan.missing,
  },
  {
    id: "manifest-schema",
    rule: "runbook.json matches Infinitary's manifest schema, using only the keys this build ships.",
    check: ({ manifest }) => {
      const fieldErrors = (fields, object, where) =>
        Object.entries(object).flatMap(([key, value]) => {
          if (!Object.hasOwn(fields, key)) return [`${where} has key ${key}, which this build does not ship`];
          return fields[key](value) ? [] : [`${where}.${key} does not match Infinitary's schema`];
        });
      return [
        ...(isString(manifest.description) ? [] : ["runbook.json has no description"]),
        ...fieldErrors(MANIFEST_FIELDS, manifest, "runbook.json"),
        ...sectionsOf(manifest).flatMap((section, index) => (!isObject(section) ? [] : [
          ...(isString(section.file) ? [] : [`crew[${index}] has no file`]),
          ...fieldErrors(SECTION_FIELDS, section, `crew[${index}]`),
          ...(isObject(section.when) ? fieldErrors(SELECTOR_FIELDS, section.when, `crew[${index}].when`) : []),
        ])),
      ];
    },
  },
  {
    id: "id",
    rule: `The runbook id is lowercase hyphen-joined words that start with a letter, at most ${ADDED_ID_MAX} characters, and not the id of a built-in runbook or app panel.`,
    check: ({ manifest }) => {
      const { id } = manifest;
      if (typeof id !== "string" || !RUNBOOK_ID.test(id)) return [`runbook id ${JSON.stringify(id)} is not lowercase hyphen-joined words`];
      if (!ADDED_ID.test(id)) return [`runbook id ${id} does not start with a letter`];
      if (id.length > ADDED_ID_MAX) return [`runbook id ${id} is longer than ${ADDED_ID_MAX} characters`];
      return TAKEN_IDS.has(id) ? [`runbook id ${id} is taken by a built-in runbook or app panel`] : [];
    },
  },
  {
    id: "name",
    rule: "The runbook has a name.",
    check: ({ manifest }) => (typeof manifest.name === "string" && manifest.name.length > 0 ? [] : ["runbook.json has no name"]),
  },
  {
    id: "author",
    rule: "An added runbook names its author.",
    check: ({ manifest }) => (typeof manifest.author === "string" && manifest.author.length > 0 ? [] : ["runbook.json has no author"]),
  },
  {
    id: "version",
    rule: "An added runbook names its version.",
    check: ({ manifest }) => (typeof manifest.version === "string" && manifest.version.length > 0 ? [] : ["runbook.json has no version"]),
  },
  {
    id: "unique-paths",
    rule: "Each output path comes from one source file.",
    check: ({ entries }) => {
      const byOut = Map.groupBy(entries, (entry) => entry.out);
      return [...byOut].filter(([, group]) => group.length > 1).map(([out, group]) => `${out} comes from ${group.map((entry) => entry.from).join(" and ")}`);
    },
  },
  {
    id: "symlink",
    rule: "A runbook holds no symbolic links.",
    check: ({ entries }) => entries.filter((entry) => entry.kind === "symlink").map((entry) => `${entry.from} is a symbolic link`),
  },
  {
    id: "extension",
    rule: "A runbook holds guidance, HTML parts, and pictures only, so a skill with a script is refused.",
    check: ({ entries }) => entries.filter((entry) => !GUIDANCE_EXTENSIONS.has(posix.extname(entry.out).toLowerCase())).map((entry) => `${entry.out} is not guidance, an HTML part, or a picture`),
  },
  {
    id: "file-count",
    rule: `A runbook holds at most ${FILE_CAP} files.`,
    check: ({ entries }) => (entries.length > FILE_CAP ? [`the runbook holds ${entries.length} files, over ${FILE_CAP}`] : []),
  },
  {
    id: "total-bytes",
    rule: `A runbook holds at most ${BYTES_CAP / 1024 / 1024} MB.`,
    check: ({ entries }) => {
      const total = entries.reduce((sum, entry) => sum + (entry.bytes?.byteLength ?? 0), 0);
      return total > BYTES_CAP ? [`the runbook holds ${total} bytes, over ${BYTES_CAP}`] : [];
    },
  },
  {
    id: "section-path",
    rule: "Each section path stays inside the runbook folder.",
    check: ({ manifest }) => sectionFiles(manifest).filter((file) => typeof file !== "string" || posix.isAbsolute(file) || posix.normalize(file).split("/")[0] === "..").map((file) => `section ${JSON.stringify(file)} leaves the runbook folder`),
  },
  {
    id: "section-text",
    rule: "A section is plain text: a .md or .txt file, or a .json file that holds one string.",
    check: (plan) => sectionFiles(plan.manifest).filter((file) => typeof file === "string").flatMap((file) => {
      if (!SECTION_EXTENSIONS.has(posix.extname(file))) return [`section ${file} is not .md, .txt, or .json`];
      if (posix.extname(file) !== ".json") return [];
      const text = textOf(plan, file);
      if (text === null) return [];
      try {
        return typeof JSON.parse(text) === "string" ? [] : [`section ${file} is JSON but not a string`];
      } catch {
        return [`section ${file} is not valid JSON`];
      }
    }),
  },
  {
    id: "tool-placeholder",
    rule: "Each {{tool:<name>}} in a crew section or a skill's Markdown names a bridged crewmate app tool.",
    check: (plan) => {
      const crew = new Set(sectionsOf(plan.manifest).map((section) => section?.file));
      return plan.entries
        .filter((entry) => entry.kind === "file" && ((entry.out.startsWith("skills/") && isText(entry)) || crew.has(entry.out)))
        .flatMap((entry) => [...decode(entry.bytes).matchAll(TOOL_PLACEHOLDER)].filter(([, name]) => !APP_TOOLS.has(name)).map(([placeholder]) => `${entry.out} uses unknown ${placeholder}`));
    },
  },
  {
    id: "skill-folder",
    rule: "Each skill is a folder with a valid name and a SKILL.md whose name matches the folder.",
    check: (plan) => plan.skillNames.filter((name) => plan.entries.some((entry) => entry.out.startsWith(`skills/${name}/`))).flatMap((name) => {
      if (!SKILL_NAME.test(name)) return [`skill folder ${name} is not a valid skill name`];
      const text = textOf(plan, `skills/${name}/SKILL.md`);
      if (text === null) return [`skill ${name} has no SKILL.md`];
      const fields = parseFrontmatter(text);
      return fields?.name === name ? [] : [`skills/${name}/SKILL.md names ${fields?.name ?? "nothing"}, not ${name}`];
    }),
  },
  {
    id: "link",
    rule: "Each relative link in the runbook's Markdown resolves to a file inside the runbook.",
    check: ({ entries }) => {
      const outs = new Set(entries.map((entry) => entry.out));
      return entries.filter((entry) => entry.kind === "file" && isText(entry)).flatMap((entry) =>
        linksOf(decode(entry.bytes)).flatMap(([, , target]) => {
          const local = localTarget(target);
          if (!local) return [];
          const resolved = posix.join(posix.dirname(entry.out), local.path);
          return posix.isAbsolute(local.path) || !outs.has(resolved) ? [`${entry.out} links to ${target}, which is not in the runbook`] : [];
        }),
      );
    },
  },
];

export function planRunbook(input) {
  const plan = assemble(input);
  const refusals = ADMISSION_RULES.flatMap((rule) => rule.check(plan).map((reason) => `${rule.id}: ${reason}`));
  if (refusals.length) return { refusals };
  return { files: new Map(plan.entries.map((entry) => [entry.out, entry.bytes])) };
}
