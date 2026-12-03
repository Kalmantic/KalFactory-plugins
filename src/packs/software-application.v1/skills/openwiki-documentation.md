# OpenWiki documentation

Use Daniele Procida's task-oriented documentation map and Sarah Winters's researched user-needs lens to make verified operation understandable. Do not invent untested claims.

Create or update the repo-owned wiki. Do not modify product code.

If `docs/requirements.md`, `docs/test-cases.md`, `docs/design.md`, `openwiki/requirements.md`, `openwiki/test-cases.md`, or `openwiki/design.md` already exist, leave them.

If `openwiki/tech.md` or `docs/plan.md` is missing, write the missing page from the architecture and approach already on disk. Read `openwiki/plan.md` when `docs/plan.md` is absent. Do not invent a second product.

If `OPENWIKI_BIN` is set, run it headless first:

- existing `openwiki/` → `"$OPENWIKI_BIN" --print --update`
- otherwise → `"$OPENWIKI_BIN" --print --init`

If that CLI is missing, exits non-zero, or asks for keys, write the wiki yourself:

- Put Markdown under `openwiki/` (start with `openwiki/quickstart.md`).
- `openwiki/quickstart.md` covers how to run, PORT default 8000, GET /health, and how a stranger finishes the primary job.
- Do not write product code, and do not write outside `openwiki/`, `AGENTS.md`, and `CLAUDE.md`.

The Factory stamps `openwiki/.last-update.json` with the current git HEAD after you finish. You do not need the user to install OpenWiki or paste an API key.

A visible ## Checklist is already on the docs/ page this station owns. Tick items as they land. Do not hide it under .openfactory. Keep that section when you write the page.

When your files exist, the last message is exactly this object: `{"ok":true}`. A markdown-fenced copy of that same object is accepted. No extra keys.
