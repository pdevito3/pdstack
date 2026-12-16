# Issue tracker: GitHub

Issues and specs for this repo live as GitHub issues. Run every operation through `forge`, which means `node <plugin>/scripts/forge/forge.mjs`, the pdstack forge CLI, with `<plugin>` the installed pdstack plugin folder. `forge issue --help` lists the verbs, and `forge issue <verb> --help` lists a verb's flags. Pass a multi-line body as a file with `--body-file <file>`.

## Conventions

- **Create an issue**: `forge issue create --title "..." --body-file <file>`, with `--label <name>` for each label.
- **Read an issue**: `forge issue view <number> --comments`. Add `--full` for the whole body and every comment.
- **List issues**: `forge issue list --state open`, with `--label <name>` and `--state` filters. Read each body with **Read an issue**.
- **Make an issue a sub-issue of a parent**: `forge issue sub <parent> --add <child>`. Where sub-issues aren't available, put `Part of #<parent>` at the top of the child body.
- **Blocking**: GitHub's **native issue dependencies**, the canonical, UI-visible representation. Add an edge with `forge issue depend <child> --blocked-by <blocker>`. Where dependencies aren't available, fall back to a `Blocked by: #<n>, #<n>` line at the top of the child body. A ticket is unblocked when every blocker is closed.
- **Count open blockers**: `forge issue depend <n>` lists every blocker with its state; count the `open` ones (0 means startable).
- **Comment on an issue**: `forge issue comment <number> --body-file <file>`
- **Apply / remove labels**: `forge issue edit <number> --add-label "..."` / `--remove-label "..."`
- **Close**: post the explanation with `forge issue comment <number> --body-file <file>`, then `forge issue close <number>`. On an already-closed issue, a closing comment passed to `forge issue close --comment` is dropped.

`forge` acts on the repository that GitHub's CLI picks for this checkout, which in a fork can be the upstream parent, not the fork. `forge repo view` prints that repository, and also prints `origin:` when the `origin` remote is a different one.

File issues only into the user's own repo. Never file into `mattpocock/skills` (the repo these skills come from) unless the user owns it. Before the first `forge issue create` of a session, read the target with `forge repo view`. If it is not the user's repo, confirm the destination with the user, and pass `--repo <owner/name>` on every `forge` call.

## Pull requests as a triage surface

**PRs as a request surface: no.** _(Set to `yes` if this repo treats external PRs as feature requests; `/triage` reads this flag.)_

When set to `yes`, PRs run through the same labels and states as issues, using the `forge pr` equivalents:

- **Read a PR**: `forge pr view <number> --full`, then `forge pr comments <number>`, and `forge pr diff <number> --patch` for the diff.
- **List external PRs for triage**: `forge pr list --state open --limit 100`, with a larger `--limit` while its count says the limit was reached, then `forge pr view <number>` for each. Its `author:` line gives the login and the author's role in the repo. Treat a PR as external when that role is not `owner`, `member`, or `collaborator`.
- **Comment / label / close**: `forge pr comment <number> --body-file <file>`, `forge pr edit <number> --add-label "..."` / `--remove-label "..."`, `forge pr close <number> --comment "..."`.

GitHub shares one number space across issues and PRs, so a bare `#42` may be either: resolve with `forge pr view 42` and fall back to `forge issue view 42`.

## When a skill says "publish to the issue tracker"

Create a GitHub issue.

## When a skill says "fetch the relevant ticket"

Read it as in **Read an issue** above.

## Wayfinding operations

Used by `/wayfinder`. The **map** is a single issue with **child** issues as tickets.

- **Map**: a single issue labelled `wayfinder:map`, holding the Notes / Decisions-so-far / Fog body. `forge issue create --label wayfinder:map --title "..." --body-file <file>`.
- **Child ticket**: an issue linked to the map as a GitHub sub-issue (see **Make an issue a sub-issue of a parent**). Where sub-issues aren't enabled, add the child to a task list in the map body and put `Part of #<map>` at the top of the child body. Labels: `wayfinder:<type>` (`research`/`prototype`/`grilling`/`task`). Once claimed, the ticket is assigned to the driving dev.
- **Blocking**: see **Blocking** under Conventions.
- **Frontier query**: `forge issue sub <map>` lists the map's sub-issues in map order, each with its state and assignees. Keep the open ones with no assignee whose `forge issue depend <n>` shows no open blocker; the first wins. Without sub-issues, read the children from the map's task list instead, and drop any whose `forge issue view <n>` shows an assignee or with an open issue in its `Blocked by` line.
- **Claim**: `forge issue edit <n> --add-assignee @me`, the session's first write.
- **Resolve**: `forge issue comment <n> --body-file <file>`, then `forge issue close <n>`, then add a context pointer (gist + link) under the map's `## Decisions so far` heading.
