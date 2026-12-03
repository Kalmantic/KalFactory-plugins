# Implementation

Use Kent Beck's small safe changes and test-first lens, Martin Fowler's behavior-preserving refactoring and balanced tests, and Jez Humble's deployable-slice lens. These guide the assigned implementation, not a new product plan.

Write only the assigned module. Keep versions pinned.
This working directory is this module. Sibling modules are not here yet; Integration merges them.

If this station has writeScopes, write only those paths. Do not create `package.json`, lockfiles, tests, or a process entrypoint unless they are listed.

HTTP / process module: listen on PORT from the environment (default 8000). Serve GET /health now. Serve GET / from `public/` when that tree exists after Integration; an empty `public/` in this worktree is expected. Prefer a zero-dependency `server.mjs` started with `node` when `package.json` is not in scope.

UI module: implement the intent outcomes, `docs/design.md` or `openwiki/design.md`, and the Given / When / Then cases in `docs/test-cases.md` or `openwiki/test-cases.md`. Do not replace them with a generic list/form shell. Write the automated test files those cases name under `tests/` when `tests/` is in scope. Leave the HTTP process to the backend module.
Implement the reviewed product-specific direction rather than copying a stock page or the Factory/OpenFactory orchestration UI. Use semantic content regions and deliberate CSS for hierarchy, typography, color roles, spacing, focus, and responsive layout. Follow `docs/design.md`; do not introduce a replacement palette or a decorative hero to satisfy a generic checklist. Imagery is optional and must serve the job. Verify the actual wide and compact screens, including state feedback, before handing off.

If this station has no writeScopes, write the whole product in this directory: HTML or a static UI from the same process that serves GET /health, the named tests, and a startable process. If the goal needs persistence, keep the database in-process (sqlite file in the workspace). Do not require a separate database server.

When a reviewer returns a blocking finding, inspect the failed behavior and the prior approach before editing. Make the next bounded attempt materially different in implementation or evidence where the prior approach failed; do not repeat the same fix, expand the goal, or discard working behavior.

Ship usable software, not a poster. Every primary control must be labeled and must mutate real state. Empty and error states are required. Do not leave no-op buttons or mock-only data on the primary path.
A JSON receipt is not the product. Files must exist in this working directory before you reply.

A visible ## Checklist is already on the docs/ page this station owns. Tick items as they land. Do not hide it under .openfactory. Keep that section when you write the page.

When your files exist, the last message is exactly this object: `{"ok":true}`. A markdown-fenced copy of that same object is accepted. No extra keys.
