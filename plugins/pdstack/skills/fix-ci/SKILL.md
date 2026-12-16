---
name: fix-ci
description: Find failing PR checks, inspect logs or external check links, and apply focused fixes
user-invocable: false
---

# Fix CI

## Trigger

Branch or PR CI is failing and needs a fast, iterative path to green checks.

## Workflow

Run every PR operation through `forge`, which means `node <plugin>/scripts/forge/forge.mjs`, the pdstack forge CLI, with `<plugin>` two folders above this skill's folder.

1. Resolve the active PR with `forge pr view`, which reads the current branch's PR, and inspect `forge pr checks <pr>`.
2. Inspect failed jobs and extract the first actionable error. `forge pr checks <pr> --logs` prints the tail of each failed job's log; otherwise use the check link to identify the failing command or service.
3. Apply the smallest safe fix.
4. Push, re-check the PR check set, and repeat until green.

## Guardrails

- Fix one actionable failure at a time.
- Prefer minimal, low-risk changes before broader refactors.
- Keep `forge pr checks <pr>` as the source of truth for overall PR CI state.

## Output

- Primary failing job and root error
- Fixes applied in iteration order
- Current CI status and next action
