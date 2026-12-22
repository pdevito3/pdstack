# pdstack

A personal, harness-agnostic agent workflow derived from [pstack](https://github.com/cursor/plugins/tree/main/pstack) and [pstack-claude](https://github.com/michael-denyer/pstack-claude). It sends each request to a playbook that plans, builds, verifies, and opens a PR.

Start it with `/pdmode <request>` in Claude Code, or with `$pdstack:pdmode <request>` in Codex.

## Install

Install pdstack from your local clone:

1. Clone the repo to `~/repos/pdstack`.
2. In Claude Code, run `/plugin marketplace add ~/repos/pdstack`.
3. Run `/plugin install pdstack@pdstack`.
4. Run `/setup-pdstack` once at the user level. It writes the model sheet at `~/.claude/pdstack-models.md`.
5. Run `/setup-pdstack` in each project repo. It writes `.agents/pdstack.json` and the `docs/agents/` docs.

To get your local edits into the installed plugin, run `/plugin marketplace update pdstack`.

On another machine, you can install from GitHub with `/plugin marketplace add pdevito3/pdstack`.

## Install in Codex

Codex uses the same clone, skills, and hooks. Below, `<codex-home>` is `$CODEX_HOME` when that variable is set and `~/.codex` otherwise.

1. Clone the repo to `~/repos/pdstack`, if you have not already.
2. Run `codex plugin marketplace add ~/repos/pdstack`.
3. Run `codex plugin add pdstack@pdstack`.
4. In the Codex TUI, run `/hooks` and trust each pdstack hook. Codex does not run plugin hooks until you trust them. The TUI saves the trust in `<codex-home>/config.toml`, and `codex exec` uses it. For one headless run without saved trust, pass `codex exec --dangerously-bypass-hook-trust`.
5. In `<codex-home>/config.toml`, add this line under the `[tools]` table to turn on the `update_plan` tool, which pdstack uses for its task list. Add the `[tools]` header only if the file does not have one yet. A second `[tools]` table is a TOML error, and Codex then does not load the config. Without `update_plan`, pdstack keeps the task list in a Markdown checklist under `pdstack/todo/` in the Git common directory.

   ```toml
   [tools]
   update_plan = { enabled = true }
   ```

6. Run `$pdstack:setup-pdstack` once. It writes the model sheet at `<codex-home>/pdstack-models.md` and sets `developer_instructions` in `<codex-home>/config.toml` to name the sheet. It does not change `AGENTS.md`, which other harnesses can share.
7. Run `$pdstack:setup-pdstack` in each project repo. It writes `.agents/pdstack.json` and the `docs/agents/` docs.

Start a task with `$pdstack:pdmode <request>`. Other skills are `$pdstack:<name>`.

After you pull new commits into the clone, run `codex plugin add pdstack@pdstack` again. Codex runs a cached copy of the plugin, and this command refreshes it.

After an update, Codex can show "Hooks need review" when the TUI starts. Until you trust the hooks again, Codex runs no pdstack hook, and `codex exec` sessions get no pdstack hook output. Select "Review hooks", make sure that the list holds only pdstack hooks, and trust them.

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

Each pdstack release publishes the runbook to the `infinitary-runbook` branch, with the release version as the runbook version. The first release after 0.11.1 makes the branch. Until that release, add the runbook from a local build folder, as described after these steps. To add it from the branch:

1. In Infinitary, ask the first mate to add the runbook at `https://github.com/pdevito3/pdstack.git#origin/infinitary-runbook`.
2. Choose **Add it** on the "Add pdstack?" card.

After a pdstack release, ask the first mate to update the runbook. Write the branch as `origin/infinitary-runbook`. Infinitary clones the repo and then checks out the part after `#`, and in a new clone only `origin/infinitary-runbook` names that branch.

To try unreleased changes, build the runbook from your clone:

1. Run `node tools/infinitary/build-runbook.mjs`. It writes the runbook to `dist/infinitary/pdstack/`.
2. In Infinitary, ask the first mate to add the runbook at the full path of that folder, for example `~/repos/pdstack/dist/infinitary/pdstack`.
3. Choose **Add it** on the "Add pdstack?" card.

After a change to pdstack, build again and ask the first mate to update the runbook. Infinitary refuses an add under an id that a different source already uses. Remove the runbook from one source before you add it from the other.

### When a release does not publish the runbook

The `release-please` workflow runs the publish job only when its `release-please` job reports `release_created`. If the publish job fails, open the failed run and choose **Re-run failed jobs**. That rerun reuses the outputs of the first `release-please` job. Do not choose **Re-run all jobs**. After release-please creates a release, it labels the release PR `autorelease: tagged`, so a second `release-please` job creates no release. The publish job then skips, and the run shows green with nothing published. You can also run the `infinitary-runbook` workflow by hand with the release tag, for example `v0.12.0`.

The publish job runs in the `infinitary-runbook` concurrency group. GitHub keeps one running and one pending run in a group. If a third run starts while one runs and one waits, GitHub cancels the waiting run, and that release gets no commit. The branch still ends on the newest release. A manual run for the skipped tag fails, because `publish-runbook.mjs` refuses a release that is not newer than the branch. The same refusal applies to a failed release when a newer release has already published. In both cases the branch keeps the newer runbook, and that is the intended end state.

## Layout

- `plugins/pdstack/` is the plugin: the `pdmode` router skill and its playbooks, the leaf skills, the principles, the agents, the stack packs, and the scripts.
- `tools/` holds the repo checks and the Infinitary runbook build. They do not ship in the plugin.
- `adapters/infinitary/` holds the runbook's config, its first-mate guide, and its crew sections.
- `provenance.json` pins each copied file to its upstream commit.
- `docs/spec/v1.md` is the v1 spec. `CONTEXT.md` defines the vocabulary.

## Credits

pdstack copies work from Lauren Tan (pstack), Michael Denyer (pstack-claude), Cursor, and Matt Pocock. See [NOTICE.md](NOTICE.md).
