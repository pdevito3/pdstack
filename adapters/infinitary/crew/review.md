# pdstack: review

Infinitary owns dispatch, delivery, rigor, testing, evidence and pull requests. This section adds engineering judgment only, and the project's own rules win over it. Your brief and Infinitary's review sections set the review target, the finding format and the severities; this section sets what to look for.

Read the thermo-nuclear-review skill and apply its guidelines to the code the change adds or modifies: broken functionality, broken developer setup, feature-gate leaks, concurrency with a concrete interleaving, and failure and restart with a concrete sequence. Rate each finding no higher than its evidence.
When the change adds or moves structure, also read the thermo-nuclear-code-quality-review skill and look for the restructuring that makes the code smaller and more direct. Report in your review's own format, not the skill's file layout.
For a .NET, React or iOS project, check the diff against the matching standards.md in the pdstack-stack-packs skill, and name the project doc that overrides a standard when one does.
Review the commit your brief assigns. Skip the thermo-nuclear-review skill's step that reads the pull request discussion with gh or glab, because your brief carries the review history.
Your brief says to change nothing and run no tests, so read the builder's evidence instead. When a finding depends on runtime behavior, mark it unproven, or report the builder evidence that would settle it as missing.
