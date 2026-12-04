---
name: ablate
description: Turn the agent-facing text of a repo into checks, delete what restates code, and keep the rest only when a blinded ablation eval proves it earns its context.
disable-model-invocation: true
---

# Ablate

Each line of agent-facing text costs context on every run, and nothing fails when an agent skips it. Convert what a machine can enforce. Delete what the code already says. Keep the rest only if removing it makes the work measurably worse.

Keep the trail in `.audit/ablate/`. Add `.audit/` to `.git/info/exclude` first, so the trail stays out of every commit, PR, and condition tree. The scripts below live in `<this skill's folder>/scripts/`.

## 1. Inventory

Run `node text-inventory.mjs` from the repo root. It lists each tracked doc, rule, and skill file with its byte size. Add any agent-facing file it missed, and drop any file outside the scope that the user set.

Mark each file's audience. A file is **agent** when only agents read it: instruction files, rules, skills. A file is **human** when people read it too: a README, an ADR, a design doc. A human file is read-only for this skill. Its claims can still become checks, but the file stays, and pruning removes only its pointer from agent context.

Split each file into claims and write one row per claim to `.audit/ablate/claims.tsv`: path, audience, claim, class, evidence. The class is one of these:

- **restates**: code, types, config, or `--help` already says it. The evidence is that source.
- **enforceable**: a lint, compiler check, typed API, or test can fail on a violation. The evidence is the check you will write.
- **judgment**: no check can catch it. Keep it only if it is concise.

Done when every line of every listed file maps to a row.

## 2. Enforce, then prune

For each enforceable claim, build the check at the highest level of the ladder in [`correct`](../correct/SKILL.md). Prove that each check fails on a real past violation, or on a planted one when history has none. Make CI run it. Then delete the prose from agent files. Delete each restates claim from agent files. Shrink the root instruction file to the judgment rows. Make one commit per class of rule.

Done when no remaining agent prose duplicates a check or the code.

## 3. Blinded ablation eval

The blinding rules of the [Eval playbook](../pdstack/playbooks/eval.md) apply to every prompt, path, and name that a replicate sees.

1. **Tasks.** Pick 1 or 2 tasks of a kind this repo gets often, posed against the head after step 2: an open issue, or a new change shaped like recent merged ones. The text under test cannot describe a change that does not exist yet, so it cannot leak the answer. Fix the interface in the prompt (a signature, a CLI flag, or an endpoint), so the probe tests can call it. Write the rubric on a 10-point scale: build, lint, and probe tests that you write, including stress tests. The probe tests stay outside every clone.
2. **Pre-register.** Before any run, write `.audit/ablate/prereg.md`: the tasks, the organic prompt, the rubric, the file list of each condition, the model and effort, the replicate count, and the prune rule. Record its `shasum -a 256` in the report. An edit after the first run voids the eval. The default prune rule: keep the smallest condition whose median score across all its replicates is within 2 points of the best median.
3. **Conditions.** From the head after step 2, build three trees that differ only in agent files and in the root file's pointers. Human files stay in every tree, because pruning cannot delete them.
   - **A**: all agent text left after step 2.
   - **B**: the root file with its pointers to domain docs (glossary, `CONTEXT.md`, ADRs), and no other agent files. When the repo has no domain docs, B equals C, so skip B.
   - **C**: the root file with no pointers. No skills or rules.

   The root file is the one Claude Code loads: `CLAUDE.md`, plus any file it imports with `@`. A repo with only `AGENTS.md` needs a `CLAUDE.md` that imports it. `git diff --stat` between the trees lists only text files. Export each tree as a fresh repo with one commit and a generic message, cloned into a new folder under `$TMPDIR`, so no parent folder adds a `CLAUDE.md`.
4. **Run.** For each task and condition, run 3 replicates, interleaved across conditions. Run each from its clone root as `claude -p "<prompt>" --permission-mode bypassPermissions --output-format stream-json --verbose`, with the same model and effort. Without the permission mode, a headless run cannot write files. Set `CLAUDE_CONFIG_DIR` to a new empty folder for each replicate. This shuts out your instruction files, plugins, skills, hooks, and memory. An empty config dir has no login, so pass `ANTHROPIC_API_KEY` or a `CLAUDE_CODE_OAUTH_TOKEN` from `claude setup-token`. Save the output as the transcript.
5. **Audit leaks.** For each replicate, run `node leaks.mjs <clone> <transcript>`. It prints the skills and plugins that the session loaded, its permission denials, and each tool use that names a path outside the clone. Built-in skills show in every condition, so compare each list with the list of a C replicate. Void and rerun a replicate that loaded a skill or plugin outside its condition, had a permission denial, or reached outside its clone, unless the path is plainly harmless, such as a package cache. Then run `node text-inventory.mjs <transcripts>` in each condition tree to count which files each replicate opened. A count is an upper bound, because the script matches paths by their ending.
6. **Grade blind.** Copy each replicate's diff against the base and its build output to a folder with a random label. Strip branch names, SHAs, commit messages, notes, and condition names. Run the probe tests on each. Then give one judge, on a model family other than the replicates', all labels in one pass with the rubric and the probe results. Keep the label map out of the judge's reach.

Done when each task and condition has 3 graded replicates that passed the leak audit.

## 4. Report and prune

Apply **principle-explain-the-number** to the scores before you trust them. With 3 replicates, report the spread, not significance.

Apply the pre-registered prune rule exactly. Delete the agent files of each condition that fails it, and remove the pointers to its human files. For a failure that recurs in 2 or more replicates, add a lint or a test per [`correct`](../correct/SKILL.md), never new prose.

**Reply:** the prereg hash, the scorecard (task by condition, each replicate's probe and judge score, and the median), the files that no replicate opened, each place where extra text helped or hurt with its transcript evidence, the voided replicates and why, the checks you added, and the files you deleted.
