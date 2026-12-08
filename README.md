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
node tools/infinitary/build-runbook.mjs
```

The provenance check clones the upstream repos into `.upstreams/` of the main checkout on its first run, and each worktree of a normal clone shares these clones. The checks need Node 24 and Git, and no packages.

## Infinitary runbook

pdstack also builds a runbook for [Infinitary](https://github.com/infinitary-labs/infinitary-apps). It gives Infinitary's crewmates pdstack's principles, review rubrics, writing standards, and stack packs, and leaves dispatch, delivery, rigor, testing, evidence, and pull requests to Infinitary.

Each pdstack release publishes the runbook to the `infinitary-runbook` branch, with the release version as the runbook version. To add it:

1. In Infinitary, ask the first mate to add the runbook at `https://github.com/pdevito3/pdstack.git#origin/infinitary-runbook`.
2. Choose **Add it** on the "Add pdstack?" card.

After a pdstack release, ask the first mate to update the runbook. Write the branch as `origin/infinitary-runbook`. Infinitary clones the repo and then checks out the part after `#`, and in a new clone only `origin/infinitary-runbook` names that branch.

To try unreleased changes, build the runbook from your clone:

1. Run `node tools/infinitary/build-runbook.mjs`. It writes the runbook to `dist/infinitary/pdstack/`.
2. In Infinitary, ask the first mate to add the runbook at the full path of that folder, for example `~/repos/pdstack/dist/infinitary/pdstack`.
3. Choose **Add it** on the "Add pdstack?" card.

After a change to pdstack, build again and ask the first mate to update the runbook. Infinitary refuses an add under an id that a different source already uses. Remove the runbook from one source before you add it from the other.

## Layout

- `plugins/pdstack/` is the plugin: the `pdstack` router skill and its playbooks, the leaf skills, the principles, the agents, the stack packs, and the scripts.
- `tools/` holds the repo checks and the Infinitary runbook build. They do not ship in the plugin.
- `adapters/infinitary/` holds the runbook's config, its first-mate guide, and its crew sections.
- `provenance.json` pins each copied file to its upstream commit.
- `docs/spec/v1.md` is the v1 spec. `CONTEXT.md` defines the vocabulary.

## Credits

pdstack copies work from Lauren Tan (pstack), Michael Denyer (pstack-claude), Cursor, and Matt Pocock. See [NOTICE.md](NOTICE.md).
