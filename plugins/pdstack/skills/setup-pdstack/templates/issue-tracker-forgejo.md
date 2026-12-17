# Issue tracker: Forgejo

Issues and specs for this repo live as issues on a Forgejo server, such as Codeberg. Run every operation through `forge`, which means `node <plugin>/scripts/forge/forge.mjs`, the pdstack forge CLI, with `<plugin>` the installed pdstack plugin folder. `forge issue --help` lists the verbs, and `forge issue <verb> --help` lists a verb's flags. Pass a multi-line body as a file with `--body-file <file>`.

`forge` reads the token from `FORGEJO_TOKEN` and sends it only to the host in `FORGEJO_TOKEN_HOST`, which is `codeberg.org` when unset. On a self-hosted server, set `FORGEJO_TOKEN_HOST` to that server's host. When a verb fails with `code: AUTH`, read its `help:` lines and ask the user for the token. Never put a token in a file of the repo.

## Conventions

- **Create an issue**: `forge issue create --title "..." --body-file <file>`, with `--label <name>` for each label.
- **Read an issue**: `forge issue view <number> --comments`. Add `--full` for the whole body and every comment.
- **List issues**: `forge issue list --state open`, with `--label <name>` and `--state` filters. Read each body with **Read an issue**.
- **Parent and child issues**: Forgejo has no sub-issues. Put `Part of #<parent>` at the top of the child body, and add the child to a task list in the parent body.
- **Blocking**: Forgejo's **native issue dependencies**, the canonical, UI-visible representation. Add an edge with `forge issue depend <child> --blocked-by <blocker>`. A ticket is unblocked when every blocker is closed.
- **Count open blockers**: `forge issue depend <n>` lists every blocker with its state; count the `open` ones (0 means startable).
- **Comment on an issue**: `forge issue comment <number> --body-file <file>`
- **Apply / remove labels**: `forge issue edit <number> --add-label "..."` / `--remove-label "..."`. The label must already exist in the repository; `forge` cannot create one, and it names a missing label in its error.
- **Close**: post the explanation with `forge issue comment <number> --body-file <file>`, then `forge issue close <number>`. Forgejo refuses to close an issue that has an open blocker. Close or remove the blocker first.

`forge` acts on the repository of the `upstream` remote when it is on the same server, and on `origin` otherwise. `forge repo view` prints that repository, and also prints `origin:` when the `origin` remote is a different one.

File issues only into the user's own repo. Before the first `forge issue create` of a session, read the target with `forge repo view`. If it is not the user's repo, confirm the destination with the user, and pass `--repo <owner/name>` on every `forge` call.

## Pull requests as a triage surface

**PRs as a request surface: no.** _(Set to `yes` if this repo treats external PRs as feature requests; `/triage` reads this flag.)_

When set to `yes`, PRs run through the same labels and states as issues, using the `forge pr` equivalents:

- **Read a PR**: `forge pr view <number> --full`, then `forge pr comments <number>`, and `forge pr diff <number> --patch` for the diff.
- **List external PRs for triage**: `forge pr list --state open --limit 100`, with a larger `--limit` while its count says the limit was reached. Forgejo does not report the author's role in the repo, so ask the user once which logins maintain it, and treat a PR from any other login as external.
- **Comment / label / close**: `forge pr comment <number> --body-file <file>`, `forge pr edit <number> --add-label "..."` / `--remove-label "..."`, `forge pr close <number> --comment "..."`.

Forgejo shares one number space across the issues and PRs of a repo, so a bare `#42` may be either: resolve with `forge pr view 42` and fall back to `forge issue view 42`.

## When a skill says "publish to the issue tracker"

Create a Forgejo issue.

## When a skill says "fetch the relevant ticket"

Read it as in **Read an issue** above.

## Wayfinding operations

Used by `/wayfinder`. The **map** is a single issue with **child** issues as tickets.

- **Map**: a single issue labelled `wayfinder:map`, holding the Notes / Decisions-so-far / Fog body. `forge issue create --label wayfinder:map --title "..." --body-file <file>`.
- **Child ticket**: an issue with `Part of #<map>` at the top of its body, listed in a task list in the map body. Labels: `wayfinder:<type>` (`research`/`prototype`/`grilling`/`task`). Once claimed, the ticket is assigned to the driving dev.
- **Blocking**: see **Blocking** under Conventions.
- **Frontier query**: read the children from the map's task list, in map order. Keep the open ones whose `forge issue view <n>` shows no assignee and whose `forge issue depend <n>` shows no open blocker; the first wins.
- **Claim**: `forge issue edit <n> --add-assignee @me`, the session's first write.
- **Resolve**: `forge issue comment <n> --body-file <file>`, then `forge issue close <n>`, then add a context pointer (gist + link) under the map's `## Decisions so far` heading.
