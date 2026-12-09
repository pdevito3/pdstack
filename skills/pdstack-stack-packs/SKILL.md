---
name: pdstack-stack-packs
description: Standards, verification and forensics for .NET, React and iOS projects. Read the matching pack before you plan, write, review or prove code in one of these stacks.
---

# pdstack stack packs

Each folder is one stack: `dotnet/`, `react/` and `ios/`. Each pack file has a Globs line under its title. Use the pack whose globs match the files you change.

- `standards.md` holds the engineering rules. Read it before you plan or write code, and check a diff against it in a review.
- `verification.md` names the real surface and the proof bar. Read it before you prove a change.
- `forensics.md` captures runtime evidence for CPU, leak, hang and visual glitch symptoms.

The project's own docs win over a pack. A pack names other skills with a `pdstack:` prefix, and in this runbook the skill has the same name without it.

Infinitary's rules win over a pack in two places:

- Evidence: keep selected proof in your task's evidence folder and bulk captures in its temporary folder, and report in the form your rigor level asks for. This replaces the packs' evidence folders, `forensicsDir` from `.agents/pdstack.json` and `$TMPDIR`, and the VERIFIED, NOT VERIFIED and INCONCLUSIVE verdicts.
- Working copy: run every proof in the task's own working copy. Where a pack says to use a throwaway worktree, use that working copy, not a sibling worktree, and revert each code edit a proof made before you commit.
