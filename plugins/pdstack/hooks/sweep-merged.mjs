#!/usr/bin/env node
import { execFileSync, spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { lockLive, mtime, parseSweepResult, readJson, SWEEP_EVERY, sweepFiles } from "../skills/pdmode/scripts/post-merge-cleanup.mjs";
import { readHookEvent } from "./read-event.mjs";

const CLEANUP = join(resolve(import.meta.dirname, ".."), "skills", "pdmode", "scripts", "post-merge-cleanup.mjs");

export const shouldStart = ({ now, logMtime, lockMtime }) =>
  !lockLive(lockMtime, now) && (logMtime === null || now - logMtime >= SWEEP_EVERY);

export const heldItems = ({ reports }) => [...new Set(reports.flatMap((report) => report.held.map(({ target, reason }) => `${target}: ${reason}`)))];

export function summaryLine(result, shownHeld = []) {
  const cleaned = result.reports.filter((report) => report.done.some((step) => step.action === "delete-local-branch")).length;
  const held = heldItems(result).filter((item) => !shownHeld.includes(item));
  if (!cleaned && !held.length) return null;
  const line = `pdstack cleaned ${cleaned} merged branch${cleaned === 1 ? "" : "es"}`;
  return held.length ? `${line}; held ${held.length}: ${held.join("; ")}` : line;
}

function showLastResult(files) {
  const result = parseSweepResult(readJson(files.result));
  const shown = readJson(files.shown);
  if (!result || result.at === shown?.at) return;
  const line = summaryLine(result, Array.isArray(shown?.held) ? shown.held : []);
  if (line) console.log(line);
  writeFileSync(files.shown, JSON.stringify({ at: result.at, held: heldItems(result) }));
}

function run({ cwd = process.cwd() }) {
  const common = execFileSync("git", ["rev-parse", "--git-common-dir"], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  const files = sweepFiles(resolve(cwd, common));
  mkdirSync(files.dir, { recursive: true });
  try {
    showLastResult(files);
  } catch {}
  if (!shouldStart({ now: Date.now(), logMtime: mtime(files.log), lockMtime: mtime(files.lock) })) return;
  const log = openSync(files.log, "w");
  spawn(process.execPath, [CLEANUP, "--merged"], { cwd, detached: true, stdio: ["ignore", log, log], windowsHide: true }).unref();
  closeSync(log);
}

// node leaves argv[1] unresolved and may set it to a non-file (`node -e ... arg`).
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
    run(await readHookEvent());
  } catch {}
}
