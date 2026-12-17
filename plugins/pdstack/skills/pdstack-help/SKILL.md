---
name: pdstack-help
description: Guides users through pstack setup, updating and reloading pdstack, /pdmode, running a named skill, and picking the skill, playbook, or principle for a task. Type /pdstack-help with a question.
---

# Poteto help

Answer the user's question about pstack, hand them a prompt they can send, and link the file the answer came from. For a help question, don't start the work. The user asked how, and a pstack run spends real tokens, so let them send the prompt.

A message that asks for work, such as "use pstack to fix this bug", is not a help question. Read [`pdmode`](../pdmode/SKILL.md) and do the work under it.

This file maps questions to the installed skills, playbooks, and platform mappings that own the answers. Read the matching source before answering. Its instructions take precedence over this map and any upstream guide, which describes Cursor and may differ from this port. The local links point into the installed plugin, so give the user the file's public copy: `https://github.com/michael-denyer/pstack-claude/blob/main/plugins/pstack/` followed by its path relative to the plugin root.

## Find out what they need

Infer the need from the message and the conversation. A named situation, such as "which skill reviews a PR?", goes straight to its section. If the need is still unclear, ask one multiple-choice question with these options, then answer only the section they pick:

- Get set up
- Keep pdstack current
- Start a task with `/pdmode`
- Pick a skill for a situation
- Fix a run that went wrong
- Make pstack my own

Check the state that changes the answer, and mention it only when it does:

- For model or routing questions, identify the runtime and installation type, then read [`setup-pdstack`](../setup-pdstack/SKILL.md#other-runtimes) for the sheet's location and how that runtime loads it. Check that configuration before saying whether defaults or overrides apply.
- No project `verify` or `verify-*` skill or other app harness means agents have no scripted way to drive the app. Mention `/create-verification-skill` when the question is about proving a change works.
- No formal verification skill in the project means no property is checked past what tests reach. Mention `/create-formal-verification-skill` when the question is about a race, an invariant, or another case tests rarely hit. When one exists and the code it covers changed after the commit it records as last in sync, mention `/maintain-formal-verification-skill` if the question touches that code.

When the model sheet is missing and it matters, ask whether the user wants to pick a model for each role and a default effort now. It matters when the user is new, the question is about setup or cost, or the answer depends on which models run. Ask at most once per chat. If the need is also unclear, ask both questions together. Offer two choices:

- Now: give them `/setup-pdstack` to type, and answer their question too.
- Later: answer their question, and add one line saying every role keeps its default model until they run `/setup-pdstack`.

## Get set up

1. Identify the user's runtime and whether they want a native plugin/package or skills-only installation. Read its section in the [README](https://github.com/michael-denyer/pstack-claude/blob/main/README.md#install) or [shared installation reference](https://github.com/michael-denyer/pstack-claude/blob/main/docs/reference.md#shared-skills-installation), then give the matching install command.
2. Read [`/setup-pdstack`](../setup-pdstack/SKILL.md), including its [Other runtimes](../setup-pdstack/SKILL.md#other-runtimes) table, before explaining model choices, effort, sheet loading, or automatic routing. After the model sheet, it offers once each to generate a verification skill and a formal verification skill for the project, unless the project already has one.
3. For a question about GitHub, Forgejo, PRs, or issues, say that pdstack runs every PR, issue, CI-check, and merge operation through `forge`, which means `node <plugin>/scripts/forge/forge.mjs`, the pdstack forge CLI, with `<plugin>` two folders above this skill's folder. `forge --help` lists its verbs, and bare `forge` prints the forge and repository it acts on. It supports GitHub and Forgejo, and no other forge. It picks the forge from the `forge` key of `.agents/pdstack.json`, then of `~/.agents/pdstack.json`, then from the server of the origin remote, as [`/setup-pdstack`](../setup-pdstack/SKILL.md#11-write-the-project-config) step 11 describes. On GitHub it runs the GitHub CLI, so the user signs in to that CLI once. On Forgejo it reads a token from `FORGEJO_TOKEN` and sends it only to the host in `FORGEJO_TOKEN_HOST`, which is `codeberg.org` when unset, so a self-hosted server needs `FORGEJO_TOKEN_HOST=<host>` as well.
4. Offer a first task prompt with a goal and a check that can pass or fail, per [`references/prompting.md`](references/prompting.md). Use the current runtime's invocation syntax from the [slash-command reference](https://github.com/michael-denyer/pstack-claude/blob/main/docs/reference.md#slash-commands).

Before giving runtime-specific instructions or adapting a recipe, read the [Codex mapping](../pdmode/references/codex-tools.md) when applicable. Its Plugin hooks section covers hook trust and skills-only installs. pdstack supports Claude Code and Codex, and no other runtime.

If cost is the worry, say where the tokens go and how to spend fewer. pstack spends extra tokens on subagents and review panels. Rerun `/setup-pdstack` and pick a lower effort or cheaper models. A role set to `auto` or `inherit-parent` runs on the chat's model, which costs less when the chat runs on a cheaper model. A shorter panel list runs fewer subagents, one for each entry. Save `/pdmode` for work that needs rigor.

## Keep pdstack current

1. Find the copy that this session loaded. On Claude Code, a loaded skill prints its `Base directory for this skill:` line. On Codex, the skill's `<path>` or the skill roots table gives it.
2. On Claude Code, if that path is outside `plugins/cache`, run `git -C <that directory> rev-parse --show-toplevel` to get the clone, then give `git -C <clone> pull --ff-only`. If it is under `plugins/cache`, give `claude plugin update pdstack@<marketplace>`, with the marketplace from `claude plugin list`, then a restart of Claude Code. On Codex, the loaded copy is under `<codex-home>/plugins/cache`, where `<codex-home>` is `$CODEX_HOME` or `~/.codex`. Give `git -C <clone> pull --ff-only` for the clone the user added with `codex plugin marketplace add`, then `codex plugin add pdstack@pdstack`, which refreshes Codex's copy.
3. Say what reloads when. A file that a skill reads by path, such as a playbook or a script, is live after the pull on Claude Code, and after `codex plugin add` on Codex. Skill descriptions, hooks, and agents reload at session start or after `/reload-plugins` on Claude Code. Skill descriptions and hooks reload in a new session on Codex. Codex loads no plugin agents, so subagents there follow the Codex mapping's Subagent policy.

## Start a task with `/pdmode`

`/pdmode` matches the task to a playbook, copies the playbook's steps into the todo list, and runs the other skills as the steps need them. A good prompt states the goal and how to tell it's done. It doesn't list skills, because a hand-written sequence tends to drop or reorder steps the playbook would keep. Read [`references/prompting.md`](references/prompting.md) before you help word one.

For whether later tasks route automatically, use the setup and runtime sources under [Get set up](#get-set-up). Check that routing is enabled for this installation before promising it. Without automatic routing, invoke `pdmode` for each new task. Mid-chat, "new task" makes the mode match a fresh playbook. For subagent defaults, read [pdmode's Subagents section](../pdmode/SKILL.md#subagents) and the current runtime's mapping.

## Pick a skill

The default answer is `/pdmode`, which runs most of the others when its steps need them. Name a skill directly when the user wants more or less of something than the playbook gives. Read the skill before you recommend it, and give one example prompt.

To run a named skill, check its frontmatter first. The user can type a skill without `user-invocable: false`, as in `/pdstack:merge-risk 123`. The bare `/<name>` works when no user or project skill has that name. Claude Code refuses a typed skill that has `user-invocable: false`, which covers most rows below. For one of those, give a prompt that names the skill, as in `use the pdstack:blast-radius skill: make parseConfig public`.

| The user wants to | Skill |
|---|---|
| Do any non-trivial task with rigor | [`/pdmode`](../pdmode/SKILL.md) |
| Check that the agent understood their goal and the problem before it starts | [`/in-your-own-words`](../in-your-own-words/SKILL.md) |
| Get a prompt rewritten deeper, not bigger, before sending it: what a top professional would add, their raw material and methods, and an outside check. It returns the prompt and doesn't do the task | [`/sharpen`](../sharpen/SKILL.md) |
| Learn the expert words for what they're building, including words borrowed from neighboring fields, with every cited source checked, and get their description rewritten with them | [`/reframe`](../reframe/SKILL.md) |
| Know how code works now, or where new code should live | [`/how`](../how/SKILL.md) |
| Know why code is shaped this way, or where a number came from | [`/why`](../why/SKILL.md) |
| Understand a change or subsystem, explained plainly | [`/teach`](../teach/SKILL.md) |
| Catch up on their own recent work on a topic | [`/recall`](../recall/SKILL.md) |
| Catch up on what changed in this chat since their last message, in plain words and small visuals, with every item waiting on them listed and decidable from the reply alone | [`/ketchup`](../ketchup/SKILL.md) |
| Catch up like `/ketchup`, in a short subtitled video of slides, with the waiting calls as text under it | [`/ketchup-video`](../ketchup-video/SKILL.md) |
| Know what a small diff could break outside itself | [`/blast-radius`](../blast-radius/SKILL.md) |
| Know whether a PR can merge on the normal gate, needs a human to read named areas, or needs a rollout plan first | [`/merge-risk`](../merge-risk/SKILL.md) |
| Settle types and module shape before code that crosses a function boundary | [`/architect`](../architect/SKILL.md) |
| Get several attempts at one brief, merged into the best one | [`/arena`](../arena/SKILL.md) |
| Run parallel checks over slices, or race workers | [`/swarm`](../swarm/SKILL.md) |
| Have different models review a diff and try to break it | [`/interrogate`](../interrogate/SKILL.md) |
| Fix a bug test-first when a cheap local test exists | [`/tdd`](../tdd/SKILL.md) |
| Apply TypeScript rules to `.ts` or `.tsx` work | [`/typescript-best-practices`](../typescript-best-practices/SKILL.md) |
| Strip comments before review, using a reviewer that didn't write them | [`/no-comments`](../no-comments/SKILL.md) |
| Clean AI tells out of prose | [`/unslop`](../unslop/SKILL.md) |
| Write docs, an RFC, a README, a PR description, or a commit message to a standard | [`/technical-writing`](../technical-writing/SKILL.md) |
| Hear the last reply again in plain words | [`/wait-what`](../wait-what/SKILL.md) |
| See the current topic as a diagram, a call tree, or one small HTML page | [`/show-me`](../show-me/SKILL.md) |
| Give agents a scripted way to drive the app and prove behavior | [`/create-verification-skill`](../create-verification-skill/SKILL.md) |
| Bring a verification skill and its feature map back in line with the app | [`/maintain-verification-skill`](../maintain-verification-skill/SKILL.md) |
| Formally verify a race, invariant, or other property that tests rarely reach | [`/create-formal-verification-skill`](../create-formal-verification-skill/SKILL.md) |
| Bring a formal verification back in line after the code it covers changed, and learn whether a failure is drift or a bug | [`/maintain-formal-verification-skill`](../maintain-formal-verification-skill/SKILL.md) |
| Show a TLA+ model or a Lean 4 proof as Mermaid charts, with the shortest path to each rule break or unproven gap | [`/statechart`](../statechart/SKILL.md) |
| Vet a performance number before reporting or acting on it | [`/benchmark-checklist`](../benchmark-checklist/SKILL.md) |
| Run a large or cross-cutting change, or one to review after stepping away | [`/figure-it-out`](../figure-it-out/SKILL.md) |
| Keep a decision log during a run, and review it afterward | [`/show-me-your-work`](../show-me-your-work/SKILL.md) |
| Pick a model for each role and a default effort | [`/setup-pdstack`](../setup-pdstack/SKILL.md) |
| Turn their own working habits into a personal mode skill | [`/automate-me`](../automate-me/SKILL.md) |
| Turn what a finished task taught into skill edits | [`/reflect`](../reflect/SKILL.md) |
| Stop agents from repeating the same mistakes in this repo | [`/correct`](../correct/SKILL.md) |
| Audit agent-facing prose, replace enforceable rules with code and checks, and prune the rest by blinded ablation | [`/no-prose`](../no-prose/SKILL.md) |
| Find their way around pstack | `/pdstack-help` |

If a skill directory next to this one is missing from the table, read its frontmatter and route by its description. The `principle-*` directories are covered under principles below.

Close calls:

- `/how` explains what the code does. `/why` explains the reasons. `/teach` runs one or both and explains the result plainly.
- `/arena` gives every worker the same brief and merges the best parts. `/swarm` splits work into slices or a race and returns one report.
- `/interrogate` reviews the diff. `/blast-radius` looks for breakage outside the diff and proves the one fact that makes the change safe. `/merge-risk` rates how much human attention the change needs before merge, and calls `/blast-radius` when a rating turns on who reads the changed code.
- `/recall` rebuilds context across recent chats. `/ketchup` covers only this chat since the user's last message. Resuming one specific chat or branch is the Session pickup playbook.
- `/figure-it-out` designs one rigorous run. The Autonomous run playbook drives one task to a finish condition.
- `/correct` starts from recurring agent mistakes and encodes fixes. `/no-prose` audits existing docs, rules, and skills top-down and deletes prose that fails blinded ablation.

Not in pdstack:

- The Cursor driver skills have no port. The driver policy in pdmode's Non-negotiables names the Claude Code equivalents, the `run` skill and a project `verify` skill.
- `/loop` is a Claude Code bundled skill, and the **writing-for-agents** skill is the skill-authoring guidance that pdstack bundles.
- pstack has no orchestrate skill. If the slash menu shows an orchestrate command, another plugin provides it.

## Playbooks and principles

Playbooks are step lists inside `/pdmode`, not skills, so they have no slash command. Inside `/pdmode`, describing the task picks one, and these phrases name one directly:

- "babysit this pr" or "check on pr 123" runs Babysit. It drives the PR to merge-ready and stops there. It doesn't merge unless the user asks to merge, land, or ship.
- "land the stack" runs Shipping.
- "take over this branch" runs Session pickup.
- "pause safely" runs Pause safely.
- "full autopilot on this queue" runs [Autopilot-full](../pdmode/playbooks/autopilot-full.md). "stack them, don't ship" runs [Autopilot-stack](../pdmode/playbooks/autopilot-stack.md). Read the selected playbook's merge rules before explaining what runs unattended.
- "run the eval playbook" runs Eval.

Without `/pdmode`, a phrase such as "babysit this pr" can start pstack's standalone [`/babysit`](../babysit/SKILL.md) skill instead. The [Playbooks section](../pdmode/SKILL.md#playbooks) lists every playbook by name. Read [Babysit](../pdmode/playbooks/babysit.md) or [Shipping](../pdmode/playbooks/shipping.md) for the port's PR workflow.

pstack has no planning skill. Claude Code's plan mode works alongside it. For work that spans phases or stacked PRs, asking `/pdmode` for a plan runs the [Multi-phase plan playbook](../pdmode/playbooks/multi-phase-plan.md), which writes the plan and doesn't implement it. When the open questions need more than one session to settle, the [Wayfinder playbook](../pdmode/playbooks/wayfinder.md) charts them as a map of decision tickets first. For a design question, the Prototype playbook or `/architect` settles it in code first.

Principles are one-rule skills that `/pdmode` reads and cites in its replies. The user rarely invokes one. They steer with the names instead, as in "apply prove it works. show me the real output." On Claude Code the `principle-*` leaves are hidden from the slash menu and `/pdmode` reads them by path. On Codex they are left out of the model's skill list and read by path through the [Codex mapping](../pdmode/references/codex-tools.md). Other runtimes may list them in their skill picker. The [Principles index](../pdmode/SKILL.md#principles) lists them.

## Fix a run that went wrong

| Symptom | Fix |
|---|---|
| The mode stopped applying after a few turns | Check the current runtime's routing configuration through the sources under Get set up. Without automatic routing, invoke `pdmode` for each task. |
| A question got treated as the next step of the last task | Say "new task", or say the turn doesn't need the mode. |
| A new model choice had no effect | Read [setup-pdstack](../setup-pdstack/SKILL.md#other-runtimes) and the current runtime's mapping, then check its sheet location and loading method. |
| Runs cost more than expected | See the cost paragraph under Get set up. |
| A skill didn't load on its own | Read its description and the current runtime's skill-loading instructions. Invoke it explicitly when needed; `/pdmode` doesn't run every skill. |
| Parallel agents overwrote each other | Give each agent its own worktree. |
| An overnight run moved but finished nothing | Read [Autonomous run](../pdmode/playbooks/autonomous-run.md) and the current runtime's wake mechanism. For a queue, read the selected Autopilot playbook above. Give the run a check that can pass or fail. |
| `forge` says a host did not answer as GitHub, or sends a self-hosted Forgejo to the GitHub CLI | No `forge` key names the server, so forge took it for GitHub Enterprise. Add `{"forge":{"type":"forgejo","host":"<host>"}}` to `.agents/pdstack.json`, or rerun `/setup-pdstack`. |
| The reply claims success from a green build | Ask for the real command, flow, stored value, or profile. That's the prove-it-works principle. |

For a run that drifts, [`references/prompting.md`](references/prompting.md) has one-line steers, and [`references/recipes.md`](references/recipes.md) has prompts to adapt.

## Make pstack my own

- [`/automate-me`](../automate-me/SKILL.md) drafts a personal mode skill from the user's own history, to use alongside `/pdmode`.
- [`/reflect`](../reflect/SKILL.md) after a session turns its lessons into skill edits the user approves.
- `/pdmode write a skill for <workflow>` runs the authoring playbook. The eval playbook tests a skill change blind.
- Fix a misbehaving skill in its own PR, not inside the feature work where it went wrong.

## Reply

Lead with the answer. Give at most one example prompt in a code block, adapted from [`references/recipes.md`](references/recipes.md) when one fits, then the link to that file. Keep it short unless the user asked for the whole map.
