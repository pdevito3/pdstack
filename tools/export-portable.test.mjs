import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { exportPortable } from './export-portable.mjs';
import { syncPrinciples } from './sync-core.mjs';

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
    const source = resolve(import.meta.dirname, '../core/skills');
    await syncPrinciples(resolve(import.meta.dirname, '..'), true);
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
    async function checkGuidance(folder) {
      for (const entry of await readdir(folder, { withFileTypes: true })) {
        assert.equal(entry.isSymbolicLink(), false);
        if (entry.isDirectory()) await checkGuidance(join(folder, entry.name));
        else {
          assert.equal(entry.isFile(), true);
          assert.match(entry.name, /\.(md|json)$/);
        }
      }
    }
    await checkGuidance(output);
    await assert.rejects(exportPortable(output), { code: 'EEXIST' });
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test('synchronizes Claude principle copies from the maintained core', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'pdstack-sync-'));
  try {
    const repository = resolve(import.meta.dirname, '..');
    await mkdir(join(temp, 'core'), { recursive: true });
    await mkdir(join(temp, 'plugins/pdstack/skills'), { recursive: true });
    await cp(join(repository, 'core'), join(temp, 'core'), { recursive: true });
    await cp(join(repository, 'adapters'), join(temp, 'adapters'), { recursive: true });
    await cp(join(repository, 'plugins/pdstack/skills'), join(temp, 'plugins/pdstack/skills'), { recursive: true });
    await syncPrinciples(temp);
    await syncPrinciples(temp, true);
    const name = 'principle-prove-it-works';
    const core = join(temp, 'core/skills', name, 'SKILL.md');
    const plugin = join(temp, 'plugins/pdstack/skills', name, 'SKILL.md');
    await appendFile(core, '\nVerify the observed result.\n');
    await assert.rejects(syncPrinciples(temp, true), /Claude principle differs from core/);
    await syncPrinciples(temp);
    assert.equal(await readFile(plugin, 'utf8'), await readFile(core, 'utf8'));
    await syncPrinciples(temp, true);
    const coreReference = join(temp, 'core/skills/create-verification-skill/references/feature-map-example/README.md');
    const pluginReference = join(temp, 'plugins/pdstack/skills/create-verification-skill/references/feature-map-example/README.md');
    await appendFile(coreReference, '\nRecord the observed result.\n');
    await assert.rejects(syncPrinciples(temp, true), /Claude verification reference differs from core/);
    await syncPrinciples(temp);
    assert.equal(await readFile(pluginReference, 'utf8'), await readFile(coreReference, 'utf8'));
    const formalCore = join(temp, 'core/skills/maintain-formal-verification-skill/SKILL.md');
    const formalPlugin = join(temp, 'plugins/pdstack/skills/maintain-formal-verification-skill/SKILL.md');
    await appendFile(formalCore, '\nReport the checked property.\n');
    await syncPrinciples(temp);
    assert.match(await readFile(formalPlugin, 'utf8'), /Report the checked property\.\n$/);
    await syncPrinciples(temp, true);
    const portable = join(temp, 'core/skills/create-verification-skill/SKILL.md');
    const text = await readFile(portable, 'utf8');
    await writeFile(portable, text.replace('For project skill paths', 'For skill placement'));
    await assert.rejects(syncPrinciples(temp, true), /Claude overlay no longer applies uniquely/);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
