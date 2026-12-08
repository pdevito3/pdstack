# pdstack: plan

Infinitary owns dispatch, delivery, rigor, testing, evidence and pull requests. This section adds engineering judgment only, and the project's own rules win over it.

Before you propose a plan, read the architect skill and the principle-foundational-thinking skill. Trace every system the change touches, sketch two shapes for it with their types, signatures and module boundaries, and propose the one where each piece of state has one owner and callers need to know least.
Read principle-functional-core when the change mixes decisions with I/O, and principle-model-the-domain when its logic keeps state or branches a lot. For a new requirement in an existing design, read principle-redesign-from-first-principles and plan the design as if the requirement had been there from the start.
Settle a fork that a run can settle with a small prototype, and keep the captain's questions to product and preference calls.
When the plan has more than one piece, read principle-sequence-verifiable-units. Each piece is one change with its own check. For each piece, name the files it edits, the one change it makes, the result a person sees and how it is verified at the rigor level it will run at. Beyond the repository's gate, that is a live check on the real product with a pass predicate, and a perf check with the number that fails, or "n/a" with a reason.
