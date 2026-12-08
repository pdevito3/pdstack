#!/usr/bin/env node
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(import.meta.dirname, '..');

async function copyMarkdown(source, destination) {
  await mkdir(destination);
  for (const entry of await readdir(source, { withFileTypes: true })) {
    const from = join(source, entry.name);
    const to = join(destination, entry.name);
    if (entry.isDirectory()) await copyMarkdown(from, to);
    // Writing the bytes, unlike copyFile, never carries a source's execute permission into the runbook.
    else if (entry.isFile() && entry.name.endsWith('.md')) await writeFile(to, await readFile(from));
    else throw new Error(`Unsupported portable skill file: ${from}`);
  }
}

export async function exportPortable(destination, repository = root) {
  const target = resolve(destination);
  const core = join(repository, 'core/skills');
  const names = (await readdir(core, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  await mkdir(target);
  await mkdir(join(target, 'skills'));
  for (const name of names) await copyMarkdown(join(core, name), join(target, 'skills', name));
  const router = join(target, 'skills/pdstack-portable');
  await mkdir(router);
  await copyMarkdown(join(repository, 'core/playbooks'), join(router, 'playbooks'));
  await writeFile(join(router, 'SKILL.md'), `---\nname: pdstack-portable\ndescription: Apply pdstack principles, verification, investigation and refactoring playbooks using the current host.\n---\n\n# pdstack portable\n\nUse the host's own instructions, tools, permissions and delivery rules. For project skills use the .agents/skills directory in Codex and the project skill directory in Infinitary. Read the applicable principle skills and report which shaped the work. For investigation read [Investigation](playbooks/investigation.md); for behavior-preserving changes read [Refactoring](playbooks/refactoring.md); for bugs read [Bug fix](playbooks/bug-fix.md); for new behavior read [Feature](playbooks/feature.md). Use the verification skills to prepare and maintain a project-specific driver or formal check. When a named leaf or delegated review is unavailable, use an equivalent host capability or report the gap; never claim a missing independent review or verification passed.\n`);
  const plugin = JSON.parse(await readFile(join(repository, 'plugins/pdstack/.claude-plugin/plugin.json'), 'utf8'));
  const manifest = { id: 'pdstack', name: 'pdstack', description: 'Engineering principles and verification guidance.', author: plugin.author.name, version: plugin.version, firstmate: 'guidance.md', crew: { file: 'guidance.md' }, skills: 'skills' };
  await writeFile(join(target, 'guidance.md'), '# pdstack guidance\n\nFollow the host’s instructions, permissions and delivery rules. For engineering work, read applicable pdstack principle skills and use the pdstack-portable skill to select an available playbook. Use the project’s verification skill for evidence on the real surface. If a needed skill, tool, review or check is unavailable, report the gap rather than claiming it passed. Project skills take precedence over runbook skills.\n');
  await writeFile(join(target, 'runbook.json'), `${JSON.stringify(manifest, null, 2)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length !== 3) {
    console.error('Usage: node tools/export-portable.mjs <new-directory>');
    process.exitCode = 1;
  } else {
    await exportPortable(process.argv[2]);
  }
}
