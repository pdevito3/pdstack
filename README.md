# pdstack

A personal, harness-agnostic agent workflow derived from [pstack](https://github.com/cursor/plugins/tree/main/pstack) and [pstack-claude](https://github.com/michael-denyer/pstack-claude). It sends each request to a playbook that plans, builds, verifies, and opens a PR.

Start it with `/pdstack <request>` in Claude Code.

## Install

Install pdstack from your local clone:

1. Clone the repo to `~/repos/pdstack`.
2. In Claude Code, run `/plugin marketplace add ~/repos/pdstack`.
3. Run `/plugin install pdstack@pdstack`.
4. Run `/setup-pdstack` once at the user level. It writes the model sheet at `~/.claude/pdstack-models.md`.
5. Run `/setup-pdstack` in each project repo. It writes `.agents/pdstack.json` and the `docs/agents/` docs.

To get your local edits into the installed plugin, run `/plugin marketplace update pdstack`.

On another machine, you can install from GitHub with `/plugin marketplace add pdevito3/pdstack`.

## Portable guidance export

The maintained source for principles, verification skills and selected playbooks is in `core/`. Claude-specific compatibility overlays live in `adapters/claude/`. After changing the core or overlays, run `node tools/sync-core.mjs` to update Claude plugin copies. The tests reject drift and overlays that no longer apply. To make a guidance-only folder for Codex or Infinitary, run:

```sh
node tools/export-portable.mjs /path/to/new-pdstack-guidance
```

The destination must not exist. The export currently includes the principles, verification-skill authoring and maintenance, formal verification guidance, and the investigation, refactoring, bug-fix and feature playbooks. It does not include Claude's hooks, scripts or the other Claude playbooks. The portable router asks the current host to use its own tools and to report unavailable verification or review capabilities.

For Codex, place the exported `skills` contents under the project's `.agents/skills/` without overwriting project skills, then use `pdstack-portable`. For Infinitary, the exported folder is a guidance-only runbook candidate; project skills take precedence over runbook skills. The repository root itself is not a runbook because it contains executable source. A Git-hosted runbook must publish the generated folder as the root of a separate Git source; each installed snapshot is updated and approved independently. Exporting does not install a runbook or change app settings.

The Claude plugin remains the entry point for its complete existing behavior. Portable guidance does not yet cover every Claude playbook or helper.

## Development

To load the working tree directly, start Claude Code with the plugin folder:

```sh
claude --plugin-dir ~/repos/pdstack/plugins/pdstack
```

Run the checks before you commit:

```sh
node --test '**/*.test.mjs'
(cd plugins/pdstack/skills/statechart/scripts && node --test 'test/*.test.ts')
node tools/lint-skills.mjs
node tools/check-provenance.mjs
```

The provenance check clones the upstream repos into `.upstreams/` of the main checkout on its first run, and each worktree of a normal clone shares these clones. The checks need Node 24 and Git, and no packages.

## Layout

- `core/` is the maintained source of shared principles, verification skills and selected playbooks; Claude plugin copies are synchronized with its adapter overlays.
- `plugins/pdstack/` is the Claude plugin: the `pdstack` router and playbooks, leaf skills, generated principle copies, agents, stack packs, and scripts.
- `tools/` holds the repo checks. They do not ship in the plugin.
- `provenance.json` pins each copied file to its upstream commit.
- `docs/spec/v1.md` is the v1 spec. `CONTEXT.md` defines the vocabulary.

## Credits

pdstack copies work from Lauren Tan (pstack), Michael Denyer (pstack-claude), Cursor, and Matt Pocock. See [NOTICE.md](NOTICE.md).
