# Codex tool mapping for pstack

pstack skills are written in Claude Code tool language (the `Skill` tool, the `Agent` tool, `AskUserQuestion`, Claude model names). On Codex the skills are the same files; only the tool names resolve differently. Read this when a pstack skill names a Claude tool, a driver or bundled skill, or a Claude model. This file is Codex-specific.

## Tool actions

| pstack / Claude action | Codex equivalent |
|------------------------|------------------|
| Read a file | `shell` (`cat`, `head`, `tail`) |
| Create / edit / delete a file | `apply_patch` |
| Run a shell command | `shell` |
| Search file contents / find files | `shell` (`rg`, `grep`, `find`, `ls`) |
| Fetch a URL | `shell` with `curl` / `wget` |
| Search the web | `web_search` |
| Invoke a skill (the `Skill` tool, `/command`) | Skills load natively. Follow the instructions presented. The router is `$pdstack:pdstack <request>`, and each other skill is `$pdstack:<name>`. |
| Dispatch a subagent (the `Agent`/`Task` tool) | `spawn_agent` |
| Dispatch N parallel subagents in one turn | N `spawn_agent` calls in one response |
| Wait for a subagent result | `wait_agent` |
| Free a finished subagent slot | `close_agent`, when the session exposes it. Some Codex hosts don't. |
| Track tasks (the todolist; `TaskCreate` / `TaskUpdate`, or `TodoWrite` on Claude Code) | `update_plan`. Codex 0.174 offers it only when `${CODEX_HOME:-~/.codex}/config.toml` sets `update_plan = { enabled = true }` under `[tools]`. Without it, keep the `todo.md` checklist from pdstack's [Platform Adaptation](../SKILL.md#platform-adaptation). |
| Ask the human a fixed-choice question (`AskUserQuestion`) | `request_user_input_async`, which Codex 0.174 offers in the TUI and in `codex exec`. Pass a `questions` array, each item with a `title` and optional `options`. The call returns `{"accepted":true}` at once and does not end the turn. The answer arrives as the user's next message. When the session does not list the tool, ask in plain text and let the user answer. |
| Read this workspace's session transcripts (Claude Code's `${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects/<encoded-cwd>/`) | Codex sessions live in `${CODEX_HOME:-~/.codex}/sessions/YYYY/MM/DD/`. Ordinary names end in `-<thread-id>.jsonl`; replacements after `thread/revert` end in `-<thread-id>_<rollout-id>.jsonl`. Revert keeps the old files. Resolve the current path from the state database's `threads.rollout_path`, matched by thread ID, rather than filename order or modification time. Archived sessions are in `${CODEX_HOME:-~/.codex}/archived_sessions/`. Older rollouts in both directories can end in `.jsonl.zst`; read those with `zstd -dc`. The first line of each rollout is a `session_meta` record. Keep only rollouts whose `payload.cwd` is the workspace or one of its worktrees. Never read other projects' sessions. |

Codex 0.174 turns subagent dispatch on by default, as `spawn_agent` and `wait_agent` in its `collaboration` namespace. On a host where it is off, `spawn_agent` is unavailable and the fan-out skills (`interrogate`, `why`, `how`, `arena`, `reflect`) degrade to a single sequential pass. A required independent review does not degrade. It stays blocked, as pdstack's [Subagents](../SKILL.md#subagents) section says.

Subagent dispatch does not lift the host's thread limit. A thread-limit error from `spawn_agent` is a capacity error, not a rejected model slug, so the skills' fallback to another model does not apply. After the first capacity rejection, stop spawning. Close a finished agent with `close_agent` before you try again, and where the session has no `close_agent`, do not assume a finished agent's slot is free.

## Subagent policy

pdstack's Subagents section sets Claude-specific defaults (`subagent_type: "pdstack:pdstack-agent"`, `run_in_background: true`). On Codex:

- There is no `pdstack-agent` subagent type. Route an ad-hoc subagent through pdstack's style by dispatching a `spawn_agent` whose instructions tell it to read the `pdstack` skill in full first.
- `spawn_agent` calls already run concurrently with your turn, so `run_in_background: true` has no separate flag. Issue the dispatch and continue.
- For `session`, run `node <pdstack-dir>/scripts/codex-session-effort.mjs` before dispatching, with `<pdstack-dir>` resolved to this skill's directory. The [helper](../scripts/codex-session-effort.mjs) reads the active turn's effort from the exact runtime log identified by `CODEX_THREAD_ID`, under `$CODEX_HOME/sessions` (default `~/.codex/sessions`). It prints the effort as JSON and no transcript text. When `config.toml` sets no `model_reasoning_effort`, the turn records no effort and Codex runs the model's default level. The helper then prints that model's `default_reasoning_level` from `$CODEX_HOME/models_cache.json`, with `"source":"model default"`. Run it again on each turn; a UI effort change must not reuse the previous turn's value.
- The helper finds the current log through `threads.rollout_path` in `$CODEX_HOME/state_*.sqlite`, or a single `-<thread-id>.jsonl` log when no indexed path is available and no replacement exists; anything else makes effort unavailable.
- Apply pdstack's task adjustment to that starting level, or to the explicit role/default effort, then pass the final level as `reasoning_effort` on `spawn_agent`, including when a model is selected explicitly. An omitted effort can use a configured subagent effort or, when a model is selected, that model's default instead of the parent's level.
- Do not guess the session's effort from a config default or a previous turn. The helper's model default is not a guess, because Codex runs that level when the turn sets none. If the helper prints `null`, ask for an explicit role or `default effort` level before dispatching. Do not substitute an omitted `reasoning_effort` for the missing starting level. Automatic `session` resolution depends on the host exposing the current thread's runtime log; it is not available on every Codex host.
- There is no `comment-sicko` subagent type either. The **no-comments** skill spawns it on Claude Code; on Codex dispatch a `spawn_agent` whose instructions tell it to read `pdstack/references/agents/comment-sicko.md` in full first.
- There are no `thermo-nuclear-review-subagent` or `thermo-nuclear-code-quality-review-subagent` types. The **thermos** skill spawns both on Claude Code; on Codex dispatch two `spawn_agent` calls whose instructions tell each to read the `thermo-nuclear-review` or `thermo-nuclear-code-quality-review` skill in full first and review only the diff and file contents in its prompt.
- Claude Code runs every subagent on this machine, so the **swarm** skill's workers and the fan-out playbooks (`autopilot-full`, `autopilot-stack`) isolate writers with worktrees. The same holds on Codex.
- Keep the rest of the policy unchanged. Pass file pointers not inlined context, give each worker its own worktree or branch when they write, review every subagent's diff yourself.

## Model names

Skills name Claude defaults (a single-role default for code/prose/judgment, a worker model for feature and refactoring code, plus a diverse-model panel for diverse-model panels; each model-consuming skill lists its own in a Models section). These slugs do not resolve on Codex. Substitute your configured Codex models:

- Single-model roles: your primary Codex model (for example `gpt-6.2-sol`).
- Roles that default to the Claude worker model (`feature, refactoring`): your fast Codex code model (for example `gpt-6.2-sol`).
- Roles that default to the strongest Claude model (`strongest judgment`): your strongest Codex model (for example `gpt-6.2-astra`).
- Diverse-model panels (`arena`, `interrogate`): the adversarial signal comes from model diversity, so use the distinct Codex models available to you. A good default panel on ChatGPT is `gpt-6.2-astra`, `gpt-6.2-sol`, `gpt-6.1-terra`, `gpt-6-luna`. If only one model family is reachable, vary reasoning effort and note in the verdict that diversity was reduced.

`/setup-pdstack` writes the configured model list to the sheet at `${CODEX_HOME:-~/.codex}/pdstack-models.md`. On Codex, set it to your Codex model slugs. Each pdstack role reads its model from that sheet. `/setup-pdstack` sets the top-level `developer_instructions` in `config.toml` to name the sheet, so every Codex session loads the pointer. An `@~/.claude/pdstack-models.md` line in `AGENTS.md` is the Claude Code sheet. Ignore it on Codex.

A role that asks for a different model family reaches Claude through the `claude` family line that `/setup-pdstack` offers. With no other family in the sheet, use a different Codex model from the one that did the work, where pdstack's Subagents section says a different Claude model, and state the gap the same way. `run-external.mjs` reads the sheet at `${CODEX_HOME:-~/.codex}/pdstack-models.md` when `CODEX_THREAD_ID` is set, as it is in each Codex shell command, and `CLAUDECODE` is not. Run a `run-external.mjs` call for the `claude` family with escalated sandbox permissions (`sandbox_permissions: "require_escalated"` on `exec_command`), because the workspace sandbox blocks the network and hides Claude's login. A `Not logged in` result from a sandboxed call means the call was sandboxed. With `approval_policy = "never"` the call cannot escalate, so the role falls back to a different Codex model and states the gap.

## Plugin hooks

The pdstack plugin ships three hooks in `hooks/hooks.json`, and Codex runs that file unchanged. `codex-mapping.mjs` runs on `SessionStart` and `SubagentStart` and, in a Codex session or subagent, gives you the absolute path of this file, so each pdstack skill reaches this mapping with no Codex line in its body. It prints nothing on Claude Code. `after-merge.mjs` runs on `PostToolUse` after each shell command and, after a `gh pr merge`, reminds you to run `post-merge-cleanup.mjs`. `route-follow-up.mjs` runs on `UserPromptSubmit` and, in a session that loaded the `pdstack` skill, reminds you to match each new request to a playbook. Codex runs plugin hooks only after the user trusts them through `/hooks`. No hook routes a session at start, so start one with `$pdstack:pdstack <request>`.

A skills-only installation does not include plugin hooks, and `codex exec --ephemeral` sends the hook no transcript path, so in both cases no hook gives you this file. In that case, request `pdstack` explicitly, because its Platform Adaptation section links this file, or add a standing instruction to `AGENTS.md`.

## Driver and bundled skills pstack references

The [driver policy](../SKILL.md#non-negotiables) selects the app driver. For skills and drivers named by these workflows, use these Codex equivalents:

| Skill or driver named in pstack | On Codex |
|---------------------------------|----------|
| `run` (drive a CLI/TUI to see a change work) | Run the app yourself via `shell` and observe the real output. |
| Project UI driver | Drive the UI with whatever automation you have, or hand the user a concrete manual check. Do not claim done without observing the artifact. |
| `loop` (recurring/self-paced re-invocation, used by `babysit`) | Codex has no `loop` skill. Re-run the step yourself on a cadence, or use a Codex scheduled task if available. |

## Per-skill notes

Affected skill entry points point here. Most skills need only the tables above. These need one more mapping:

| Skill | On Codex |
|-------|----------|
| `interrogate` | The `subagent_type`/`model` dispatch fields map to `spawn_agent`; substitute your configured Codex models and keep the adversary panel model-diverse. |
| `setup-pdstack` | The skill's [Codex](../../setup-pdstack/SKILL.md#codex) section and Other runtimes table name the Codex sheet path and how it loads; the slugs are your Codex models (see Model names above). The role rows are identical. |
| `no-comments` | There is no `comment-sicko` subagent type; see Subagent policy above. |
| `thermos` | There are no thermo-nuclear subagent types; see Subagent policy above. |
| `teach` | Running `how` and `why` in parallel maps to `spawn_agent` fan-out; image generation uses the configured Codex equivalent. |
| `create-verification-skill` | The generated skill lands under `.claude/skills/verify/` on Claude Code; write it to Codex's project-skill location instead. The app-driving harness is platform-neutral. |
| `maintain-verification-skill` | The parallel per-feature source readers map to `spawn_agent` fan-out; the project-local skill lives under Codex's skills location, not `.claude/skills/`. |
| `create-formal-verification-skill` | Write the generated skill to Codex's project-skill location, named for the area it verifies. The verifier and its run command are platform-neutral. |
| `maintain-formal-verification-skill` | Project skills, the formal verification skill among them, live under Codex's project-skill location. |
| `babysit` | `loop` and `AskUserQuestion` resolve through the tables above. |
| `architect` | A large or contested design goes through the **arena** skill, so its `spawn_agent` fan-out and model substitution apply here too. |
| `arena` | The parallel candidates and the cross-judge map to `spawn_agent`; substitute your configured Codex models for the runners and the cross-judge pool (see Model names above). |
| `how` | The one read-only subagent maps to `spawn_agent`. |
| `reflect` | The transcript finder reads Claude Code's layout under `${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects/`, so work from the conversation in your context, as the skill allows when the finder finds nothing. |
| `recall` | Search this workspace's Codex rollouts (see Tool actions). Do not list or read `${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects/`. It holds Claude Code transcripts, not this session's history. In a rollout, chat messages are the `response_item` records whose `payload.type` is `message`, with the speaker in `payload.role`. Skip `developer` records, which are injected instructions. |
| `show-me-your-work` | Check the log against this run's current Codex rollout, using `CODEX_THREAD_ID` and the state index as described in Tool actions. A filename suffix alone cannot select the current file after revert. If the current path is unavailable or ambiguous, report that the audit could not run instead of guessing a rollout. Do not read Claude Code's projects directory. |
| `swarm` | Each worker is a `spawn_agent` call on your configured Codex model, and those calls already run concurrently; give each writing worker its own worktree or output directory (see Subagent policy above). |
| `why` | List MCP servers from the tools Codex exposes to the session, not from `.mcp.json` or `claude mcp list`. |

## Vendored scripts

`skills/pdstack/scripts/` ships the `watch-pr` PR watcher and `worktree-audit.mjs`. The `watch-pr/ship-pr` command owns pending-merge inspection and cancellation; `resume.mjs` owns the shared checkpoint locator described in [Resume storage](resume-storage.md). These scripts are Node.js with no dependencies and run the same on Codex. Invoke each through `shell` as `node <path>`, the extensionless `watch-pr/watch-pr` and `watch-pr/ship-pr` included. They need `gh`, or `origin` when the forge is Origin. The audit follows each link in a worktree's ancestor directories with `stat` and matches it by the directory it lands on. A dangling or looping link is ignored. Any other link that `stat` cannot follow puts every worktree under the link's directory in `review`, with a warning that names the link. `worktree-audit.mjs` scans Codex sessions under `$CODEX_HOME/sessions` and `$CODEX_HOME/archived_sessions` (default `~/.codex`), along with any Claude Code or Pi transcript directory that exists. It imports the transcript walker from `skills/reflect/scripts/find-transcript.mjs`, so keep the `reflect` skill installed beside `pdstack`.

## Instructions file

Where a pstack skill says "your instructions file", on Codex that is `AGENTS.md` (project root, plus `${CODEX_HOME:-~/.codex}/AGENTS.md` global). On Claude Code it is `CLAUDE.md`.
