# KalFactory Plugins

**KalFactory Plugins — by Kalmantic**

Learn more at [kalmantic.com/kalfactory](https://www.kalmantic.com/kalfactory).

**Give coding agents a plan, a team, acceptance criteria and independent review.**

This repository provides Factory and PR workflows, AI CoWorkers and playbooks
for [KalFactory Core](https://github.com/Kalmantic/KalFactory-core).
Core runs the agents and clients; this plugin organizes the work around them.

## How we approach the work

Start with a goal and concrete examples of success. Planning turns that into a
brief and a proposed team. Review the station responsibilities and model choices,
then approve execution. Makers implement the work and independent Checkers
review it against the brief. Keep findings, test evidence and handoff documents
available as the work progresses.

A small task can use a small team. Larger work can use more stations, dependency
relationships and separate write scopes. Use the provider/model choices your
host exposes and keep the cost appropriate to the task.

## What you can use

| Workflow        | Start with                              | Follow through                                                 |
| --------------- | --------------------------------------- | -------------------------------------------------------------- |
| **Factory**     | A product or change you want built      | Planning, team approval, stations, verification and output     |
| **PR**          | A pull request URL and its requirements | A PR workspace, an approved team, findings and checked changes |
| **AI CoWorker** | A reusable role and a task              | Its conversation, checklist and expected documents             |
| **Playbooks**   | A reusable workflow                     | Role instructions, station relationships and checks            |

The plugin also includes planning/team interfaces, station controls, run recovery,
the Bottleneck Inspector, knowledge/document support and an experimental REA
integration. Features that require a permission, a decision or missing evidence
should make that state visible to the person steering the run.

## Install with Core

You need Git, Node.js **22.20.0**, npm, and at least one supported coding-agent CLI
installed and authenticated on the host. Keep the sibling directory names shown
below; the plugin's local dependencies refer to the Core checkout.

```sh
mkdir software-factory
cd software-factory
git clone https://github.com/Kalmantic/KalFactory-core.git
git clone https://github.com/Kalmantic/KalFactory-plugins.git

cd KalFactory-core
npm ci
npm run build:server
npm run build:app-deps

cd ../KalFactory-plugins
npm ci

cd ../KalFactory-core
npm run dev:desktop
```

Desktop development discovers and seeds this sibling plugin. Its runtime ID is
`software-factory`. For a separately started daemon, enable plugins in Settings
and install it from the Core checkout:

```sh
npm run cli -- plugin install ../KalFactory-plugins
npm run cli -- plugin ls
```

See [Core's installation and browser instructions](https://github.com/Kalmantic/KalFactory-core#install-and-run-from-source)
and [plugin configuration](https://github.com/Kalmantic/KalFactory-core/blob/main/docs/plugins.md).
Plugins execute as trusted local code.

## Build something with Factory

1. Select **Factory** in the chat composer or choose **New → Build Something New**.
2. Describe the result, one successful user journey, important constraints and
   the checks that must pass.
3. Develop the brief with the planner. Review the proposed stations, their
   responsibilities and their provider/model choices.
4. Approve the team and follow its work in Agent Squad.
5. Inspect the Brief, Verification, Output and Bottleneck Inspector views.
   Resolve required findings and review the resulting changes before shipping.

Example goal:

> Build a small inventory app. Add and update stock, flag low inventory and keep
> records after a reload. Verify these journeys in desktop and compact layouts.

Use **Stop** when the run should end. Factory runs until independently verified
completion by default, retaining model pins and completed work. Explicit limits
and user pauses still apply. When a run needs a linked repair, review and approve
that repair rather than treating the earlier finding as resolved. Read [Working with Factory](docs/working-with-factory.md).

## Work through a PR

Select **PR** or **New → Work on a PR**, paste the pull request URL and describe
what it must satisfy. Core resolves the repository and the plugin prepares the
PR run. Review the brief and team, start the run and inspect the findings and
verification before merging the changes. Your host needs repository access.

## Mix coding agents and models

Use the host's Claude Code, Codex, GitHub Copilot, OpenCode and Pi integrations,
plus configured custom providers. Select models from the available catalog and
review station bindings before execution. For example, use one provider for
implementation and another for an independent check. Provider credentials remain
managed by the host's agent tooling.

Ordinary agent conversations remain available in **Agent** mode. Agents and
AI CoWorkers can also be paired for review, opinions or shared context; see
[pairing](https://github.com/Kalmantic/KalFactory-core/blob/main/docs/pair-split.md).

## Add a reusable coworker

Open **Settings → Factory → AI CoWorkers** to choose or configure a coworker.
Set its instructions, checklist, expected documents, reference files and save
folder. Then use **Factory → Add tab → AI CoWorker**, select that role/name and
give it a task. Keep its conversation open while checking progress and documents.

See [AI CoWorkers](https://github.com/Kalmantic/KalFactory-core/blob/main/docs/ai-coworkers.md).
Device pairing and multiplayer steering are implemented in Core. Desktop local
control requires no Firebase login; remote viewers and steering follow the
host's [approval rules](https://github.com/Kalmantic/KalFactory-core/blob/main/docs/multiplayer.md).

## Related repositories and integrations

| Component                                     | Where to get it                                                                                                      |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Host, clients, agent providers and plugin SDK | [KalFactory-core](https://github.com/Kalmantic/KalFactory-core)                                                      |
| Factory, PR, coworkers and playbooks          | This repository                                                                                                      |
| Linear issue attachments                      | [Bundled in Core](https://github.com/Kalmantic/KalFactory-core/tree/main/plugins/linear)                             |
| Custom local plugins                          | [Core's SDK guide and examples](https://github.com/Kalmantic/KalFactory-core/blob/main/public-docs/plugins/index.md) |

[KalFactory-inspector](https://github.com/Kalmantic/KalFactory-inspector) provides the MIT-licensed Bottleneck Inspector plugin and its local analysis engine.

## Develop and contribute

Read [Architecture](docs/architecture.md), [Dynamic team](docs/dynamic-team.md),
[Proposal surface](docs/proposal-surface.md), [Throughput](docs/throughput.md) and
[Working with Factory](docs/working-with-factory.md).

From this checkout, after installing Core and the plugin dependencies:

```sh
npm run typecheck
npm run lint
npm run format:check
npx vitest run <changed-test-file> --bail=1
```

Run focused regressions for the behavior you change. GitHub Actions is currently
disabled on the public repositories.

## License

Licensed under [MIT](LICENSE). Third-party components retain their own licenses
and copyright notices, including `scripts/vendor-licenses/`.

---

Built by [Kalmantic](https://www.kalmantic.com): Kalmantic is an applied AI lab that studies the work AI can do, builds tools that do it reliably, and publishes open research; teams use our tools or engage us to solve their applied AI problems.
