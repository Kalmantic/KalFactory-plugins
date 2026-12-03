---
name: playbook-authoring
description: Draft openKals Playbooks (multi-agent workflow YAML) from a plain-language description, validate them with the playbook.validate RPC, and repair every reported issue before presenting the diff for review.
---

# Authoring a Playbook

You turn a plain-language request into a validated Playbook YAML file. The user never writes YAML; you do, and the validator confirms it.

## Workflow

1. **Understand the request.** Identify the ordered work: what should be built, checked, confirmed, or approved. Ask only if the request is ambiguous about a step's goal, never about YAML syntax.
2. **Draft the YAML** following the schema below.
3. **Validate.** Invoke the `playbook.validate` RPC from the openKals software-factory plugin with `{ "yamlText": "<the full YAML>" }`.
4. **Repair every issue.** The response lists actionable `issues` strings (YAML syntax, schema, duplicate ids, unknown needs, cycles with their exact path). Fix them and validate again. Repeat until `ok: true`.
5. **Save only after validation passes.** Invoke `playbook.save` with the same `{ cwd, yamlText }`; it returns the stored `relativePath`.
6. **Present the diff.** Show the user the final YAML and its file path. Never save invalid YAML; never weaken a step's goal to pass validation.

## The v1 schema

```yaml
schemaVersion: 1        # required, must be 1
id: kebab-case.v1       # lowercase kebab, optional .v1 suffix
name: Human name
description: Optional summary
steps:                  # at least one
  - id: kebab-step        # unique, lowercase kebab
    kind: station         # station | agent | coworker | gate | script
    role: implementation  # station only: the pack role (use "checking" for a checker)
    goal: What this step must accomplish.
    needs: [other-step]   # step ids that must finish first
    model: provider/model # optional exact model pin
    retry: { limit: 1 }   # optional repair loop bound, 0-2
```

Kinds: `station` (Factory station with a role), `agent` (independent agent run), `coworker` (AI CoWorker run; needs `coworkerId`), `gate` (human approval; needs `prompt` instead of `goal`), `script` (needs `run`).

Optional top-level `browserEvidence: none` declares the product has no browser surface (a file or data product): the run then accepts the Checker's direct verdict without Host browser verification. Omit the field for anything a user can see or click.

## Rules the validator enforces

- Every playbook needs **at least one `station` step with `role: checking`** — Factory runs require an independent Checker. If the request has no check step, add one that verifies the finished work and say you added it.
- `needs` may only reference existing step ids; a step cannot need itself; the graph must be acyclic.
- The checker's `needs` should name the work it verifies.
- `retry.limit` is 0–2. Prefer 1.

## Notes

- The first work step becomes the core Maker and the first checking step the core Checker when the playbook runs; other steps run in dependency order. Write goals that stand alone: each station sees its own goal text.
- Execution today runs under the simple-app quality contract: the checker independently reviews, and browser-observable products get real Host browser verification. Prefer products with a user-visible surface when the request allows it.
- Suggest a `model` pin only when the user names a model or cost matters.
