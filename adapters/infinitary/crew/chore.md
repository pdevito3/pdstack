# pdstack: chore

Infinitary owns dispatch, delivery, rigor, testing, evidence and pull requests. This section adds engineering judgment only, and the project's own rules win over it.

A chore that reshapes code changes its structure and keeps its behavior. When the work shows a bug or a missing feature, report it as follow-up work and keep this change structural.
1. Pin the behavior first with the existing tests that cover it, or with an equivalence script, kept out of the commit, that records what the code does now and compares it after. Type checks and lint are not a pin. Testing rules decide whether the change adds a test.
2. Name the structure the code is missing (principle-model-the-domain) and the target shape as if built today (principle-foundational-thinking, principle-redesign-from-first-principles). Read the architect skill when the target crosses a function boundary.
3. Subtract first. Delete dead code, one-caller wrappers, redundant validators and orphan references (principle-subtract-before-you-add, principle-laziness-protocol).
4. Move in small steps that keep the pin green. For an API reshape, migrate every caller and delete the old API in the same change, with no shim (principle-migrate-callers-then-delete-legacy-apis). Check each rename against strings, prose and back-references.
5. When your rigor level asks for proof beyond the repository's gate, prove on the real product that the behavior is unchanged (principle-prove-it-works).
6. Keep the change only when it lowers reader load (principle-minimize-reader-load), and revert it when it does not.
