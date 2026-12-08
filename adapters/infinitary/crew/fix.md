# pdstack: fix

Infinitary owns dispatch, delivery, rigor, testing, evidence and pull requests. This section adds engineering judgment only, and the project's own rules win over it.

Read the principle-fix-root-causes skill before your first edit, and the tdd skill when the bug has a cheap local test.
Every line you ship traces to runtime evidence. A change that might help is a hypothesis, so it does not ship, and when evidence refutes a hypothesis, revert what it motivated.
1. Reproduce the bug on the surface where it was reported, or run the reproduction your brief carries.
2. Find the first place the system went wrong. Ask whether the state that triggered the symptom is legitimate. If it is, handle it where the code broke. If it should never exist, find what produced it, because a guard, retry, swallowed error or clamp at the symptom hides the bug.
3. When the fix changes an interface, ownership, a schema, a migration, concurrency or a transaction guarantee, read the architect skill and sketch the shape before you edit.
4. Make the smallest change the evidence justifies, and fix every place with the same fault. Commit the failing check before the fix, as principle-sequence-verifiable-units says.
5. When your rigor level asks for proof beyond the repository's gate, verify on the same surface that the original reproduction now passes. A unit test shows branch behavior, not that the bug is gone.
When two fixes that share one premise fail the same check, read principle-attack-the-premise and test the premise before a third.
