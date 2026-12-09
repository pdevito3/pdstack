import { join, resolve } from "node:path";

const CODEX_ROLLOUT = /(?:^|[\\/])rollout-[^\\/]*\.jsonl$/;
const MAPPING = join(resolve(import.meta.dirname, ".."), "skills", "pdstack", "references", "codex-tools.md");

export const isCodex = ({ transcript_path }) => CODEX_ROLLOUT.test(transcript_path);

export function mappingPointer(event) {
  if (!isCodex(event)) return null;
  return [
    `pdstack plugin hook (${event.hook_event_name}): this session runs on Codex, and pdstack's skills name Claude Code tools, models, and skills.`,
    `Before you follow any pdstack skill, read the Codex platform mapping at ${MAPPING}, including its per-skill notes.`,
  ].join(" ");
}
