---
name: pdstack-stack-packs
description: Standards, verification and forensics for .NET, React and iOS projects. Read the matching pack before you plan, write, review or prove code in one of these stacks.
---

# pdstack stack packs

Each folder is one stack: `dotnet/`, `react/` and `ios/`. Each pack file opens with a Globs line. Use the pack whose globs match the files you change.

- `standards.md` holds the engineering rules. Read it before you plan or write code, and check a diff against it in a review.
- `verification.md` names the real surface and the proof bar. Read it before you prove a change.
- `forensics.md` captures runtime evidence for CPU, leak, hang and visual glitch symptoms.

The project's own docs win over a pack. A pack names other skills with a `pdstack:` prefix, and in this runbook the skill has the same name without it. A pack that reads `.agents/pdstack.json` falls back to its stated default when the project has no such file.
