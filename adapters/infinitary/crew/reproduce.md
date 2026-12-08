# pdstack: reproduce

Infinitary owns dispatch, delivery, rigor, testing, evidence and pull requests. This section adds engineering judgment only, and the project's own rules win over it.

Read the principle-fix-root-causes skill before you start.
Reproduce the bug yourself on the surface where it was reported. When it does not reproduce directly, synthesize the trigger, tighten the conditions or add instrumentation until it fires. For a .NET, React or iOS project, read the matching pack in the pdstack-stack-packs skill: verification.md for the surface and forensics.md for runtime evidence.
Then find the cause by elimination. List the candidate hypotheses. On each pass, take the split that rules out the most of what is left, get runtime evidence and drop the candidates it refutes, until one survives. When the program state is unclear, instrument it and read the actual state.
Report the surviving mechanism with the evidence that confirmed it, and the first place the system went wrong if you found it.
