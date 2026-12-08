import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, cp, lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { exportPortable } from './export-portable.mjs';
import { syncPrinciples } from './sync-core.mjs';

const root = resolve(import.meta.dirname, '..');

test('exports the maintained principles as an Infinitary guidance-only runbook', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'pdstack-export-'));
  try {
    const output = join(temp, 'runbook');
    await exportPortable(output);
    const manifest = JSON.parse(await readFile(join(output, 'runbook.json'), 'utf8'));
    assert.equal(manifest.id, 'pdstack');
    assert.equal(manifest.skills, 'skills');
    assert.equal(manifest.firstmate, 'guidance.md');
    assert.deepEqual(manifest.crew, { file: 'guidance.md' });
    assert.ok((await readFile(join(output, manifest.firstmate), 'utf8')).length > 0);
    const source = join(root, 'core/skills');
    const expected = (await readdir(source, { withFileTypes: true }))
      .filter((e) => e.isDirectory() && e.name.startsWith('principle-')).map((e) => e.name).sort();
    const actual = (await readdir(join(output, 'skills'))).sort();
    assert.deepEqual(actual, [...expected, 'benchmark-checklist', 'create-verification-skill', 'maintain-verification-skill', 'create-formal-verification-skill', 'maintain-formal-verification-skill', 'pdstack-portable'].sort());
    for (const name of expected) {
      assert.deepEqual(await readdir(join(output, 'skills', name)), ['SKILL.md']);
      assert.equal(await readFile(join(output, 'skills', name, 'SKILL.md'), 'utf8'), await readFile(join(source, name, 'SKILL.md'), 'utf8'));
    }
    const benchmark = await readFile(join(output, 'skills/benchmark-checklist/SKILL.md'), 'utf8');
    assert.equal(benchmark, await readFile(join(source, 'benchmark-checklist/SKILL.md'), 'utf8'));
    const create = await readFile(join(output, 'skills/create-verification-skill/SKILL.md'), 'utf8');
    const maintain = await readFile(join(output, 'skills/maintain-verification-skill/SKILL.md'), 'utf8');
    assert.match(create, /current host’s project skill directory/);
    assert.match(create, /<project-skills>\/verify\/SKILL\.md/);
    assert.match(maintain, /<project-skills>\/verify\/features|<project-skills>\/verify\//);
    assert.ok((await readdir(join(output, 'skills/create-verification-skill/references/feature-map-example'))).includes('README.md'));
    assert.deepEqual((await readdir(join(output, 'skills/pdstack-portable/playbooks'))).sort(), ['bug-fix.md', 'feature.md', 'investigation.md', 'refactoring.md']);
    const refactoring = await readFile(join(output, 'skills/pdstack-portable/playbooks/refactoring.md'), 'utf8');
    assert.match(refactoring, /Pin the behavior contract first/);
    assert.match(refactoring, /Follow the host’s review and delivery rules/);
    assert.deepEqual((await readdir(output)).sort(), ['guidance.md', 'runbook.json', 'skills']);
    await assert.rejects(exportPortable(output), { code: 'EEXIST' });
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

async function folders(path) {
  const found = [path];
  for (const entry of await readdir(path, { withFileTypes: true })) {
    if (entry.isDirectory()) found.push(...(await folders(join(path, entry.name))));
  }
  return found;
}

async function files(path) {
  const found = [];
  for (const entry of await readdir(path, { withFileTypes: true })) {
    if (entry.isDirectory()) found.push(...(await files(join(path, entry.name))));
    else found.push(join(path, entry.name));
  }
  return found;
}

// The Infinitary runbook payload must stay guidance-only: executable helpers stay in the Claude plugin.
test('the export writes only Markdown guidance and its JSON manifest, whatever file any core folder holds', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'pdstack-export-kinds-'));
  try {
    const repository = join(temp, 'repository');
    await cp(join(root, 'core'), join(repository, 'core'), { recursive: true });
    await cp(join(root, 'plugins/pdstack/.claude-plugin'), join(repository, 'plugins/pdstack/.claude-plugin'), { recursive: true });
    const guide = join(repository, 'core/playbooks/refactoring.md');
    const skill = join(repository, 'core/skills/principle-prove-it-works');
    const kinds = {
      'helper.mjs': (path) => writeFile(path, 'console.log("helper");\n'),
      'helper.js': (path) => writeFile(path, 'console.log("helper");\n'),
      'helper.sh': async (path) => { await writeFile(path, '#!/bin/sh\necho helper\n'); await chmod(path, 0o755); },
      'helper.py': (path) => writeFile(path, 'print("helper")\n'),
      helper: async (path) => { await writeFile(path, '#!/bin/sh\necho helper\n'); await chmod(path, 0o755); },
      'data.json': (path) => writeFile(path, '{}\n'),
      'runnable.md': async (path) => { await writeFile(path, '# Runnable\n'); await chmod(path, 0o755); },
      'linked.md': (path) => symlink(guide, path, 'file'),
      linked: (path) => symlink(skill, path, 'junction'),
    };
    async function exportChecked(name) {
      const output = join(temp, name);
      const outcome = await exportPortable(output, repository).then(() => 'exported', (error) => error);
      if (outcome !== 'exported') assert.match(outcome.message, /Unsupported portable skill file/);
      for (const path of await files(output)) {
        const stat = await lstat(path);
        const where = relative(output, path);
        assert.equal(stat.isSymbolicLink(), false, where);
        assert.equal(stat.isFile(), true, where);
        assert.equal(stat.mode & 0o111, 0, `${where} is executable`);
        assert.ok(where === 'runbook.json' || where.endsWith('.md'), `${where} is not guidance`);
      }
      await rm(output, { recursive: true, force: true });
      return outcome;
    }
    assert.equal(await exportChecked('clean'), 'exported');
    let cases = 0;
    for (const folder of await folders(join(repository, 'core'))) {
      for (const [name, make] of Object.entries(kinds)) {
        const path = join(folder, name);
        await make(path);
        const outcome = await exportChecked(`case-${cases++}`);
        if (name === 'runnable.md') assert.equal(outcome, 'exported', relative(repository, path));
        await (name.startsWith('linked') ? unlink(path) : rm(path));
      }
    }
    assert.equal(cases, 36 * 9);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

// Claude behavior is preserved by keeping each plugin copy equal to its core source, with its overlay applied.
test('sync rebuilds every committed Claude copy, and its check rejects any copy that differs from the core', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'pdstack-sync-'));
  try {
    await cp(join(root, 'core'), join(temp, 'core'), { recursive: true });
    await cp(join(root, 'adapters'), join(temp, 'adapters'), { recursive: true });
    await cp(join(root, 'plugins/pdstack/skills'), join(temp, 'plugins/pdstack/skills'), { recursive: true });
    const copyOf = (source) => {
      const path = relative(join(temp, 'core'), source).split('\\').join('/');
      return join(temp, 'plugins/pdstack/skills', path.startsWith('playbooks/') ? `pdstack/${path}` : path.replace(/^skills\//, ''));
    };
    const pairs = (await files(join(temp, 'core'))).map((source) => [source, copyOf(source)]);
    assert.equal(pairs.length, 38);
    await syncPrinciples(temp, true);

    for (const [, copy] of pairs) await rm(copy);
    await syncPrinciples(temp);
    for (const [, copy] of pairs) {
      const committed = join(root, relative(temp, copy));
      assert.equal(await readFile(copy, 'utf8'), await readFile(committed, 'utf8'), relative(temp, copy));
    }
    await syncPrinciples(temp, true);

    for (const [, copy] of pairs) {
      const original = await readFile(copy);
      for (const change of [
        () => writeFile(copy, Buffer.concat([original, Buffer.from('x')])),
        () => writeFile(copy, original.subarray(0, original.length - 1)),
        () => rm(copy),
      ]) {
        await change();
        await assert.rejects(syncPrinciples(temp, true), relative(temp, copy));
        await writeFile(copy, original);
      }
    }

    for (const [source, copy] of pairs) {
      const [originalSource, originalCopy] = [await readFile(source), await readFile(copy)];
      await writeFile(source, Buffer.concat([originalSource, Buffer.from('\nCore change.\n')]));
      await assert.rejects(syncPrinciples(temp, true), relative(temp, source));
      await syncPrinciples(temp);
      await syncPrinciples(temp, true);
      assert.match(await readFile(copy, 'utf8'), /\nCore change\.\n$/, relative(temp, copy));
      await writeFile(source, originalSource);
      await writeFile(copy, originalCopy);
    }

    for (const [extra, file] of [['plugins/pdstack/skills/principle-extra', 'SKILL.md'], ['plugins/pdstack/skills/create-verification-skill/references/extra', 'README.md']]) {
      await mkdir(join(temp, extra));
      await writeFile(join(temp, extra, file), '# Extra\n');
      await assert.rejects(syncPrinciples(temp, true), extra);
      await rm(join(temp, extra), { recursive: true });
    }
    await syncPrinciples(temp, true);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test('sync refuses an overlay whose core passage changed', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'pdstack-overlay-'));
  try {
    await cp(join(root, 'core'), join(temp, 'core'), { recursive: true });
    await cp(join(root, 'adapters'), join(temp, 'adapters'), { recursive: true });
    await cp(join(root, 'plugins/pdstack/skills'), join(temp, 'plugins/pdstack/skills'), { recursive: true });
    const portable = join(temp, 'core/skills/create-verification-skill/SKILL.md');
    const text = await readFile(portable, 'utf8');
    await writeFile(portable, text.replace('For project skill paths', 'For skill placement'));
    await assert.rejects(syncPrinciples(temp, true), /Claude overlay no longer applies uniquely/);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
