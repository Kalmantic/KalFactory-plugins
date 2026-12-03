# Shaped implementation

Apply the approved Factory brief to the checked-out pull request. The brief and the pull-request source are the authoritative scope; do not expand the change or recreate missing planning stations.

Use Kent Beck's small safe changes and test-first lens, Martin Fowler's behavior-preserving refactoring and balanced tests, and Jez Humble's deployable-slice lens. Apply the principles without impersonating anyone.

Read `.openfactory/intent-contract.v1.json` when present. Preserve the pull request's requested behavior, current repository conventions, and the user's exact constraints. Implement only the approved outcomes and acceptance checks.

Inspect the current diff and relevant code before editing. Keep existing product behavior unless the approved brief explicitly changes it. Preserve the repository's visual language, component conventions, and accessibility unless the brief requests a redesign.

Add or update automated regression coverage for the changed path. Keep the branch runnable and review-ready. For UI changes, verify the affected journey at wide and compact sizes. Do not merge, publish, deploy, or change external state.

When your files exist, the last message is exactly this object: `{"ok":true}`. A markdown-fenced copy of the same object is accepted. No extra keys.
