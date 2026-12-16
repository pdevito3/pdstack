// AXI output for the forge CLI: TOON text on stdout, `help[n]:` next steps,
// and errors as `error:` and `code:` lines. The error and help shapes follow
// gh-axi (MIT, (c) 2026 Kun Chen). The quoting rules follow the TOON
// reference encoder @toon-format/toon (MIT, (c) 2025 Johann Schopplich).
// See NOTICE.md.

const NUMERIC_LIKE = /^[+-]?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i;

function escape(value) {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t")
    .replace(/[\u0000-\u001F]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

function isSafeUnquoted(value) {
  return (
    value !== "" &&
    !/^[ \t]|[ \t]$/.test(value) &&
    !["true", "false", "null"].includes(value) &&
    !NUMERIC_LIKE.test(value) &&
    !/[:"\\[\]{},\u0000-\u001F]/.test(value) &&
    !value.startsWith("-") &&
    !value.startsWith("#")
  );
}

function primitive(value) {
  if (value === null || value === undefined) return "null";
  if (typeof value === "string") return isSafeUnquoted(value) ? value : `"${escape(value)}"`;
  return String(value);
}

const key = (name) => (/^[A-Z_][\w.]*$/i.test(name) ? name : `"${escape(name)}"`);

const isPrimitive = (value) => value === null || value === undefined || typeof value !== "object";

function encodeArray(name, items, indent) {
  if (items.every(isPrimitive)) return [`${indent}${key(name)}[${items.length}]: ${items.map(primitive).join(",")}`.trimEnd()];
  const fields = Object.keys(items[0]);
  const flat = items.every(
    (item) => !Array.isArray(item) && Object.keys(item).join() === fields.join() && fields.every((f) => isPrimitive(item[f])),
  );
  if (!flat) throw new Error(`toon: ${name} must hold primitives or rows with the same flat fields`);
  return [
    `${indent}${key(name)}[${items.length}]{${fields.map(key).join(",")}}:`,
    ...items.map((item) => `${indent}  ${fields.map((f) => primitive(item[f])).join(",")}`),
  ];
}

function encodeObject(object, indent) {
  return Object.entries(object).flatMap(([name, value]) => {
    if (value === undefined) return [];
    if (Array.isArray(value)) return encodeArray(name, value, indent);
    if (isPrimitive(value)) return [`${indent}${key(name)}: ${primitive(value)}`];
    return [`${indent}${key(name)}:`, ...encodeObject(value, `${indent}  `)];
  });
}

// Encodes the subset of TOON the forge CLI prints: nested objects, primitive
// arrays, and tables of rows that share the same flat fields.
export function encode(object) {
  return encodeObject(object, "").join("\n");
}

export function truncate(text, limit) {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}... (truncated, ${text.length} chars total, use --full)`;
}

export function renderHelp(lines) {
  if (lines.length === 0) return "";
  return [`help[${lines.length}]:`, ...lines.map((line) => `  ${line}`)].join("\n");
}

export function renderOutput(blocks, hints = []) {
  return [...blocks, renderHelp(hints)].filter(Boolean).join("\n");
}

export function renderError(error) {
  return renderOutput([encode({ error: error.message, code: error.code })], error.hints ?? []);
}
