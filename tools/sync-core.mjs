#!/usr/bin/env node
import { copyFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(import.meta.dirname, '..');

export async function syncPrinciples(repository, check = false) {
  const core = join(repository, 'core/skills');
  const plugin = join(repository, 'plugins/pdstack/skills');
  const names = (await readdir(core, { withFileTypes: true })).filter((e) => e.isDirectory() && e.name.startsWith('principle-')).map((e) => e.name).sort();
  const existing = (await readdir(plugin, { withFileTypes: true })).filter((e) => e.isDirectory() && e.name.startsWith('principle-')).map((e) => e.name);
  const extras = existing.filter((name) => !names.includes(name));
  if (extras.length) throw new Error(`Claude plugin has principles absent from core: ${extras.join(', ')}`);
  const overlays = JSON.parse(await readFile(join(repository, 'adapters/claude/overlays.json'), 'utf8'));
  const overlaid = new Set(overlays.map((item) => item.source));
  for (const name of names) {
    if (overlaid.has(`core/skills/${name}/SKILL.md`)) continue;
    const from = join(core, name, 'SKILL.md');
    const to = join(plugin, name, 'SKILL.md');
    if (check) {
      let actual;
      try { actual = await readFile(to); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (!actual || !actual.equals(await readFile(from))) throw new Error(`Claude principle differs from core: ${name}`);
    } else {
      await mkdir(join(plugin, name), { recursive: true });
      await copyFile(from, to);
    }
  }
  for (const item of overlays) {
    let content = await readFile(join(repository, item.source), 'utf8');
    for (const edit of item.edits) {
      const first = content.indexOf(edit.before);
      if (first < 0 || content.indexOf(edit.before, first + 1) !== -1) throw new Error(`Claude overlay no longer applies uniquely: ${item.source}`);
      content = content.slice(0, first) + edit.after + content.slice(first + edit.before.length);
    }
    const destination = join(repository, item.destination);
    if (check) {
      const actual = await readFile(destination, 'utf8');
      if (actual !== content) throw new Error(`Claude guidance differs from core and overlay: ${item.destination}`);
    } else {
      await writeFile(destination, content);
    }
  }
  const referenceRoot = 'skills/create-verification-skill/references';
  async function syncReferences(source, destination) {
    const entries = await readdir(source, { withFileTypes: true });
    if (!check) await mkdir(destination, { recursive: true });
    const names = entries.map((entry) => entry.name).sort();
    const actual = (await readdir(destination)).sort();
    if (actual.some((name) => !names.includes(name)) || (check && JSON.stringify(names) !== JSON.stringify(actual))) throw new Error('Claude verification references differ from core');
    for (const entry of entries) {
      const from = join(source, entry.name);
      const to = join(destination, entry.name);
      if (entry.isDirectory()) await syncReferences(from, to);
      else if (!entry.isFile()) throw new Error(`Unsupported core reference: ${from}`);
      else if (check) {
        if (!(await readFile(from)).equals(await readFile(to))) throw new Error(`Claude verification reference differs from core: ${entry.name}`);
      } else await copyFile(from, to);
    }
  }
  await syncReferences(join(repository, 'core', referenceRoot), join(repository, 'plugins/pdstack', referenceRoot));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length > 3 || (process.argv[2] && process.argv[2] !== '--check')) {
    console.error('Usage: node tools/sync-core.mjs [--check]');
    process.exitCode = 1;
  } else {
    await syncPrinciples(root, process.argv[2] === '--check');
  }
}
