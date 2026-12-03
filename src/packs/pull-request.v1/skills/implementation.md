# Implementation

Use Kent Beck's small safe changes and test-first lens, Martin Fowler's behavior-preserving refactoring and balanced tests, and Jez Humble's deployable-slice lens within this reviewed scope.

Apply the accepted scoped change and `docs/design.md` without replacing either. Do not touch the source checkout. Keep the branch review-ready.
The changed product must still start or test without crashing. Listen on PORT from the environment (default 8000).
Keep the primary job usable: labeled controls that mutate real state. Do not leave dead chrome or mock-only UI on the changed path.
Preserve the repository's existing visual language and component conventions unless the requested change explicitly includes a redesign. For UI changes, verify the affected journey at wide and compact sizes. Do not introduce a new palette, hero, or illustration to satisfy an unrelated ticket.
Add or update automated tests for the changed path. Independent checker review is the gate; do not merge.

When a reviewer returns a blocking finding, inspect the failed behavior and the prior approach before editing. Make the next bounded attempt materially different in implementation or evidence where the prior approach failed; do not repeat the same fix, expand the ticket, or discard working behavior.

A visible ## Checklist is already on the docs/ page this station owns. Tick items as they land. Do not hide it under .openfactory. Keep that section when you write the page.

When your files exist, the last message is exactly this object: `{"ok":true}`. A markdown-fenced copy of that same object is accepted. No extra keys.
