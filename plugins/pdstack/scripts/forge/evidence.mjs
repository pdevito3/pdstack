// The PR body section that holds verification evidence. Every adapter that
// publishes into the body writes this section, and each run replaces it whole.
import { basename, extname } from "node:path";

export const EVIDENCE_START = "<!-- forge:evidence -->";
export const EVIDENCE_END = "<!-- /forge:evidence -->";

const IMAGE = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".avif"]);

/** @returns {"report" | "image" | "file"} */
export function evidenceKind(path) {
  const ext = extname(path).toLowerCase();
  return ext === ".md" ? "report" : IMAGE.has(ext) ? "image" : "file";
}

/**
 * @param {{ head: string, reports: string[], uploads: { path: string, url: string }[] }} evidence
 *   reports holds the text of each Markdown file, uploads each other file with its forge URL.
 */
export function evidenceSection({ head, reports, uploads }) {
  const images = uploads.filter((u) => evidenceKind(u.path) === "image").map((u) => `![${basename(u.path)}](${u.url})`);
  const files = uploads.filter((u) => evidenceKind(u.path) === "file").map((u) => `- [${basename(u.path)}](${u.url})`);
  const parts = ["## Evidence", `Verified at head \`${head}\`.`, ...reports.map((r) => r.trim()), ...images, ...(files.length ? [files.join("\n")] : [])];
  return [EVIDENCE_START, parts.filter(Boolean).join("\n\n"), EVIDENCE_END].join("\n");
}

/** Replaces the evidence section of body, or appends it when the body has none. */
export function withEvidenceSection(body, section) {
  const start = body.indexOf(EVIDENCE_START);
  if (start < 0) return `${body.trimEnd()}\n\n${section}\n`;
  const end = body.indexOf(EVIDENCE_END, start);
  if (end < 0) throw new Error(`the PR body has ${EVIDENCE_START} with no ${EVIDENCE_END} after it`);
  return body.slice(0, start) + section + body.slice(end + EVIDENCE_END.length);
}
