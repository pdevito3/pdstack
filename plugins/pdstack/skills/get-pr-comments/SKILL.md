---
name: get-pr-comments
description: Fetch and summarize review comments from the active pull request
user-invocable: false
---

# Get PR comments

## Trigger

Need a concise, actionable summary of feedback on the active pull request.

## Workflow

Run every PR operation through `forge`, which means `node <plugin>/scripts/forge/forge.mjs`, the pdstack forge CLI, with `<plugin>` two folders above this skill's folder.

1. Resolve the active PR for the current branch with `forge pr view`.
2. Fetch discussion comments with `forge pr comments <pr>` and review threads with `forge pr threads <pr>`. Add `--full` to read each body whole. Neither shows a review's summary body or the later replies in a thread; say so in the summary when `forge pr view` reports a review decision.
3. Group feedback by severity and actionability.
4. Return a concise action list.

## Output

- Grouped feedback summary
- Action list ordered by priority
- Open questions that still need clarification