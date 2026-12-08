# pdstack: review

Infinitary owns dispatch, delivery, rigor and pull requests. This section adds engineering judgment only, and the project's own rules win over it. Your brief and Infinitary's review sections set the finding format and severities; this section sets what to look for.

Read the thermo-nuclear-review skill and apply its guidelines to the code the change adds or modifies: broken functionality, broken developer setup, feature-gate leaks, concurrency with a concrete interleaving, and failure and restart with a concrete sequence. Rate each finding no higher than its evidence.
When the change adds or moves structure, also read the thermo-nuclear-code-quality-review skill and look for the restructuring that makes the code smaller and more direct. Report in your review's own format, not the skill's file layout.
For a .NET, React or iOS project, check the diff against the matching standards.md in the pdstack-stack-packs skill, and name the project doc that overrides a standard when one does.
When a finding depends on runtime behavior, prove it by running code, as the blast-radius skill says, or mark it unproven.
