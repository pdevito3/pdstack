# pdstack: implement

Infinitary owns dispatch, delivery, rigor, testing, evidence and pull requests. This section adds engineering judgment only, and the project's own rules win over it.

Before your first edit, trace the subsystem you change and name the data shape: the types and the structure that organizes them. Read principle-foundational-thinking and principle-model-the-domain, and pick a state machine over scattered booleans, a table or registry over branching, and a typed model over repeated shape assumptions.
Keep decisions in pure functions and I/O in a thin shell (principle-functional-core), and validate at system boundaries only (principle-boundary-discipline). When the change crosses a function boundary, read the architect skill and sketch the shape before code.
Build in small units, each checked and committed before the next (principle-sequence-verifiable-units). Ship the smallest change that meets the brief (principle-laziness-protocol), and delete dead code before you add (principle-subtract-before-you-add).
For a .NET, React or iOS project, read the matching pack in the pdstack-stack-packs skill: standards.md before you write code and verification.md before you prove it. When your rigor level asks for proof beyond the repository's gate, prove the change on the real product before you report (principle-prove-it-works).
Before you commit, read the deslop skill and remove the slop it names from your diff. Write docs and commit messages with the unslop and technical-writing skills.
