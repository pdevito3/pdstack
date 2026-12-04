---
name: ablate
description: Turn the agent-facing text of a repo into checks, delete what restates code, and keep the rest only when a blinded ablation eval proves it earns its context.
disable-model-invocation: true
---

# Ablate

Each line of agent-facing text costs context on every run, and nothing fails when an agent skips it. Convert what a machine can enforce. Delete what the code already says. Keep the rest only if removing it makes the work measurably worse.

Keep the trail in `.audit/ablate/`. Keep `.audit/` out of every condition tree.

## 1. Inventory

Run `node <this skill's folder>/scripts/text-inventory.mjs` from the repo root. It lists each tracked doc, rule, and skill file with its byte size. Add any agent-facing file it missed.

Split each file into claims and write one row per claim to `.audit/ablate/claims.tsv`: path, claim, class, evidence. The class is one of these:

- **restates**: code, types, config, or `--help` already says it. The evidence is that source. Delete the claim.
- **enforceable**: a lint, compiler check, typed API, or test can fail on a violation. The evidence is the check you will write.
- **judgment**: no check can catch it. Keep it only if it is concise.

Done when every line of every listed file maps to a row.

## 2. Enforce, then prune

For each enforceable claim, build the check at the highest level of the ladder in [`correct`](../correct/SKILL.md). Prove that each check fails on a real past violation, or on a planted one when history has none. Make CI run it. Then delete the prose. Delete each restates claim. Shrink the root instruction file to the judgment rows. Make one commit per class of rule.

Done when no remaining prose duplicates a check or the code.

## 3. Blinded ablation eval

The blinding rules of the [Eval playbook](../pdstack/playbooks/eval.md) apply to every prompt, path, and name that a replicate sees.

1. **Tasks.** Pick 1 or 2 real merged changes from history that exercise the remaining text. The parent commit is the start state. The rubric is objective: build, lint, the merged change's tests, and stress tests that you write. These probe tests stay hidden from the replicates.
2. **Pre-register.** Before any run, commit `.audit/ablate/prereg.md`: the tasks, the organic prompt, the rubric and its 10-point scale, the exact file list of each condition, the model and effort, the replicate count, and the prune rule. The default prune rule: drop the larger text set unless its median beats the next smaller set by at least 2 points. A tie keeps the smaller set.
3. **Conditions.** From one base commit, build three trees that differ only in the text under test:
   - **A**: all text left after step 2.
   - **B**: the root file plus domain docs only (glossary, `CONTEXT.md`, ADRs).
   - **C**: the root file only. No skills, rules, or other docs.

   `git diff --stat` between the trees lists only text files. Export each tree as a fresh repo with one commit, a generic message, and no other branches.
4. **Run.** For each task and condition, run 3 replicates. Each is a fresh headless session in its own clone, with the same model, effort, and prompt. Shut out the user's own text: user-level instruction files, plugins, skills, hooks, and memory. Record each session as `--output-format stream-json`. Interleave the run order across conditions.
5. **Audit leaks.** Run `text-inventory.mjs` in each condition tree with that condition's transcripts. Read the init record of each transcript and match its skills, plugins, and memory against the condition. Void and rerun a replicate that loaded text outside its condition, or that read the probe tests.
6. **Grade blind.** Copy each replicate's diff against the base and its build output to a folder with a random label. Strip branch names, SHAs, commit messages, notes, and condition names. Run the probe tests on each. Then give one judge, on a model family other than the replicates', all labels in one pass with the rubric and the probe results. Keep the label map out of the judge's reach.

Done when each task and condition has 3 graded replicates that passed the leak audit.

## 4. Report and prune

Apply **principle-explain-the-number** to the scores before you trust them. With 3 replicates, report the spread, not significance.

Apply the pre-registered prune rule exactly, and delete each text set that fails it. For a failure that recurs in 2 or more replicates, add a lint or a test per [`correct`](../correct/SKILL.md), never new prose.

**Reply:** the scorecard (task by condition, each replicate's probe and judge score, and the median), the files that no replicate opened, each place where extra text helped or hurt with its transcript evidence, the checks you added, and the files you deleted.
