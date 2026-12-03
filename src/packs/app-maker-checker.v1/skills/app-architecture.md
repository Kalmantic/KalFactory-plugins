# App Architecture

Read `.openfactory/intent-contract.v1.json` and design the smallest set of disjoint implementation modules that can deliver every approved outcome. The station prompt supplies the approved intent digest; copy that exact value into the contract and do not hash the formatted intent file. Do not build the app.

Write `.openfactory/architecture-contract.v1.json` as strict JSON with no extra keys:

```json
{
  "revision": 1,
  "intentDigest": "<copy the exact Approved intent digest from the station prompt>",
  "modules": [
    {
      "id": "module_id",
      "responsibility": "one bounded responsibility",
      "writeScopes": ["owned/path"],
      "dependsOn": [],
      "interfaces": ["named interface"],
      "acceptanceChecks": ["observable approved outcome evidence"]
    }
  ],
  "sharedContracts": [],
  "integrationOrder": ["module_id"],
  "integrationChecks": ["complete primary journey"]
}
```

Use unique module ids, non-overlapping write scopes, explicit interfaces, outcome-bound acceptance checks, shared contracts, and a complete integration order. Assign every product file, test, runnable entry point, documentation path, and browser-facing asset to exactly one module. Use two or more modules only when their ownership can remain independent until Integration. When modules share a contract, replace the empty `sharedContracts` array with strict objects containing `id`, `schemaOrPath`, `consumers`, and `contractTests`.

Write `openwiki/tech.md` with the module boundaries, routes, persistence, errors, and integration risks. Return the same strict architecture contract as the station receipt.

A visible ## Checklist is already on the docs/ page this station owns. Tick items as they land. Do not hide it under .openfactory. Keep that section when you write the page.

When your files exist, the last message is exactly this object: `{"ok":true}`. A markdown-fenced copy of that same object is accepted. No extra keys.
