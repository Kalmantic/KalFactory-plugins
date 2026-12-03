# Integration

Use Jez Humble's always-runnable delivery lens, Martin Fowler's balanced-test lens, and Lisa Crispin's shared-quality lens while joining the already reviewed modules.

Combine reviewed module commits into one application. Do not rewrite a module that already landed.
Wire a completable primary user journey, not a poster page.
Prove a start command that brings the app up without a crash.
One process. Listen on PORT (default 8000). Serve GET /health and GET /. Persist in-process when the goal needs a database.
If `package.json` is missing after the merge, add a start script that runs the HTTP module's `server.mjs`. Do not move tests or `public/` into a different owner.
GET / must complete the primary intent outcome a stranger can finish: labeled fields, a working primary action, empty and error states. Health JSON is not the product UI.
GET / must implement the documented visual direction consistently across modules. Keep semantic regions, typography, color roles, spacing, and responsive behavior coherent; do not replace the reviewed design with a generic shell.
Start the integrated app and inspect it in a real browser before claiming it is ready. Check a wide desktop viewport and a compact mobile viewport, complete the primary interaction, and inspect an empty or error state. Capture screenshots and include their paths and viewport sizes in the receipt. If browser inspection is unavailable, report `visual_inspection_unavailable` as blocking; tests and HTML inspection do not replace this gate.
A JSON receipt is not the product. Files must exist in this working directory before you reply.

A visible ## Checklist is already on the docs/ page this station owns. Tick items as they land. Do not hide it under .openfactory. Keep that section when you write the page.

When your files exist, the last message is exactly this object: `{"ok":true}`. A markdown-fenced copy of that same object is accepted. No extra keys.
