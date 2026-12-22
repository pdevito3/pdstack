### Multi-phase or multi-PR plan

Resolve the driver skill through [pdmode's Non-negotiables](../SKILL.md#non-negotiables).

**You own the plan, not the code. The plan is a checklist an owner runs box by box and the operator audits from the evidence.** The plan is the deliverable. Do not implement.

1. When the change is one or two files with an obvious approach, skip the plan. Say so and stop.
2. Given a wayfinder map with open tickets or entries in Not yet specified, run Work the map of `playbooks/wayfinder.md` instead and stop. Given a cleared map, skip the questions its decisions answer, and put each new question that needs more than one session on it as a ticket and stop. Without a map, if the open questions need more than one session to settle, run `playbooks/wayfinder.md` instead and stop. Settle the remaining open questions by prototype before you write, per `playbooks/prototype.md`. Ask the operator only about a product or preference call that no run can settle.
3. Write the plan file under `planPath` from `.agents/pdstack.json` (default `~/.claude/orchestrate/<slug>/docs/`), unless the operator names a path. Open with what changes, the PR ids in landing order, and the dependency graph, which says which PRs are independent and branch from trunk, which wait for which, and the files each may touch. Name the execution playbook there as well, `playbooks/autopilot-stack.md` when a PR builds on another, or `playbooks/autopilot-full.md` when each PR stands alone. Then one section per PR. One PR is one change with its own evidence (the **sequence-verifiable-units** principle skill). Each section has checkboxes for what it depends on, the files it edits, the one change it builds, the result you see, and its verification.
4. Tests alone are not sufficient verification for a PR with a surface to drive. A PR is verified only when its unit, live, and perf boxes are all checked. Each live box drives the real surface through the driver skill, in its own worktree, with a concrete scenario and a pass predicate. For a PR with nothing to drive, the live box holds the tests and gates that replace the drive, per [pdmode's Non-negotiables](../SKILL.md#non-negotiables). The perf box names the metric, the probe, the trunk baseline measured first, and the number that fails. A PR that changes an interaction waits for the operator's review before merge.
5. Hand back the plan path and stop. Execution starts on the operator's explicit go.

**Reply:** the plan path, the PR ids with their dependencies and the review-gated set, and what stays unproven.
