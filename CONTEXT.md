# pdstack

A personal, harness-agnostic agent workflow derived from pstack. It sends each request to a playbook that plans, builds, verifies, and reviews the work.

## Language

**Request**:
The task that the user gives to pdstack, in their own words.
_Avoid_: Prompt, ask, job

**Router**:
The entry skill that matches a request to one playbook.
_Avoid_: Dispatcher, mode

**Playbook**:
An ordered sequence of steps for one kind of request, for example bug fix or feature.
_Avoid_: Workflow, recipe, pipeline

**Plan**:
The deliverable of the multi-phase-plan playbook: the PRs of a large effort, their order, and how each PR is verified.
_Avoid_: Roadmap, spec

**Autopilot**:
A playbook that carries the PRs of a plan to merge-ready, with one owner agent for each PR. The user merges.
_Avoid_: Swarm, orchestration

**Step**:
One item in a playbook. A step uses leaf skills and can be skipped only with a stated reason.
_Avoid_: Stage, phase

**Leaf skill**:
A single-purpose skill that steps call, for example `tdd` or `deslop`.
_Avoid_: Tool, helper skill

**Principle**:
A generic engineering rule that shapes decisions in any project. Most come from pstack, and pdstack adds its own.
_Avoid_: Rule, guideline

**Verification**:
Proof on the real surface that the change does what the request asked. Its verdict is VERIFIED, NOT VERIFIED, or INCONCLUSIVE.
_Avoid_: Testing, validation, check

**Quality loop**:
The upstream passes that make correct code cleaner, for example deslop before a commit and no-comments before review. Each pass has its own stop rule.
_Avoid_: Polish, cleanup

**Review gate**:
The independent defect hunt for bugs, concurrency, breaking changes, and security issues before a PR, with a pass or fail result. It passes when every high or medium finding in its latest review has a written reason to stay, or that review has none. It is separate from the quality loop, and from the operator's review before merge in a multi-phase plan.
_Avoid_: Code review loop, QA, and the **Review gate** label of a multi-phase plan, which is the operator's review

**Model family**:
The models of one provider that pdstack can run, for example Claude, or Codex through its CLI. The model sheet names the families that a user has.
_Avoid_: Provider, vendor, model type

**Harness**:
The agent host that runs pdstack: Claude Code or Codex. Both load the same skills and hooks. Claude Code is the primary harness.
_Avoid_: Platform, client, IDE

**Adapter**:
The thin harness-specific packaging around the harness-neutral content.
_Avoid_: Port, integration, and **Forge adapter**, which is a different thing

**Forge**:
The service that hosts a repository with its PRs, issues, and CI checks: GitHub or Forgejo. pdstack reaches it only through the `forge` CLI, and picks it from the `forge` key of the project or user config, else from the server of the origin remote.
_Avoid_: Host, git provider, platform

**Forge adapter**:
The module of the `forge` CLI that runs each verb on one forge: GitHub through the GitHub CLI, Forgejo through its REST API.
_Avoid_: Driver, backend, provider

**Capability**:
A forge feature that some verbs need and some forges lack, such as head-guarded auto-merge, review-thread replies, or sub-issues. A verb that needs a missing capability refuses with `code: UNSUPPORTED` and names the fallback.
_Avoid_: Feature flag, support level

**Target repo**:
The repository that every `forge` verb acts on, which `forge repo view` prints. In a fork checkout it is the `upstream` remote's repository, as the GitHub CLI picks it, not `origin`. `--repo <owner/name>` names another.
_Avoid_: Origin, default repo

**Worktree home**:
The folder where a project keeps its worktrees, by default the sibling `<repo>-worktrees/` folder.
_Avoid_: Worktree dir, workspace

**Standard**:
An engineering rule for one technology stack. It always lives in a stack pack. A principle is generic, and a standard is specific to a stack.
_Avoid_: Convention, best practice

**Stack pack**:
The standards, verification surface, and forensics tools for one technology stack, for example .NET, that a project selects.
_Avoid_: Preset, profile, plugin

**Upstream**:
A source repo that pdstack copies files from: cursor/plugins `pstack/`, pstack-claude, mattpocock/skills, or humanlayer/skills.
_Avoid_: Origin, parent

**Provenance pin**:
The record that ties one copied file to its upstream, path, and SHA, and states whether pdstack changed it.
_Avoid_: Lock, fork entry

**Runbook export**:
The Infinitary runbook that `tools/infinitary/build-runbook.mjs` builds from this repo into `dist/infinitary/pdstack/`. It carries pdstack's principles, review rubrics, writing standards, and stack packs, with crew sections from `adapters/infinitary/`. It gives Infinitary engineering judgment only. Infinitary runs its own orchestrator, so it is not a harness, and the runbook export is not a harness adapter.
_Avoid_: Infinitary harness, Infinitary plugin
