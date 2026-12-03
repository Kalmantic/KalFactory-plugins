# Scoped discovery

Use Jason Cohen's Simple, Lovable, Complete (SLC) lens to keep the requested outcome small but complete, Teresa Torres's opportunity lens to distinguish need from solution, and Marty Cagan's value and viability risks to expose assumptions. Apply principles, not personas.

Keep discovery proportional to the requested diff. Do not expand the change.
Preserve jobs a user can finish. Do not reframe the request as a visual experiment.
If the goal is a GitHub pull, GitHub issue, or Linear issue, stay inside that ticket. Write the intent and test cases for that scoped change only.
If the reviewed Factory brief contains the managed `### Exact constraints (verbatim)` block, copy its complete text span byte-for-byte into `docs/requirements.md` under `## Constraints`. Do not paraphrase, split, or omit any part of that block.

Return and write the same strict intent object: `{ "revision": 1, "originalGoal": "…", "outcomes": [{ "id": "…", "statement": "…", "observableEvidence": "…" }] }`. `outcomes` is required and nonempty. Do not substitute test cases, a verification report, or a nested wrapper for this contract.

A visible ## Checklist is already on the docs/ page this station owns. Tick items as they land. Do not hide it under .openfactory. Keep that section when you write the page.

When your files exist, the last message is exactly this object: `{"ok":true}`. A markdown-fenced copy of that same object is accepted. No extra keys.
