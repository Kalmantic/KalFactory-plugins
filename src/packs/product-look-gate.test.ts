import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { applyProductLookGate } from "./product-look-gate.server";

const directories: string[] = [];
const LOCALHOST_FORM =
  "<html><body><header><h1>Notes</h1></header><main><label>Title <input></label><button>Save</button></main></body></html>";

afterEach(async () => {
  const { rm } = await import("node:fs/promises");
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("applyProductLookGate", () => {
  test("keeps a documentation-only rejection and passed evidence without alleging unrelated failures", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-doc-finding-"));
    directories.push(cwd);
    await mkdir(path.join(cwd, ".openfactory"));
    await writeFile(
      path.join(cwd, ".openfactory", "intent-contract.v1.json"),
      JSON.stringify({
        intent: {
          outcomes: [
            { id: "health_endpoint_working", statement: "Health endpoint works" },
            { id: "counter_ui_functional", statement: "Increment works" },
            { id: "documentation_complete", statement: "Document approved references" },
          ],
        },
      }),
    );
    const review = {
      verdict: "reject",
      blocking: [
        {
          outcomeId: "documentation_complete",
          issue: "Approved requirement citations are missing from docs/design.md.",
        },
      ],
      passedOutcomeIds: ["health_endpoint_working", "counter_ui_functional"],
      evidence: { tests: { status: "passed", exitCode: 0 } },
    };
    expect(
      JSON.parse(
        await applyProductLookGate({
          primaryOutcome: "review_ready_change",
          role: "checking",
          cwd,
          authorProvider: "claude/haiku",
          rawText: JSON.stringify(review),
        }),
      ),
    ).toEqual({
      ...review,
      blocking: [
        {
          ...review.blocking[0],
          issue: "Claude missed: Approved requirement citations are missing from docs/design.md.",
        },
      ],
    });
  });

  test("bounces a Greenfield checker that accepted a localhost shell", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-look-"));
    directories.push(cwd);
    await mkdir(path.join(cwd, "public"), { recursive: true });
    await writeFile(path.join(cwd, "public", "index.html"), LOCALHOST_FORM);
    const raw = await applyProductLookGate({
      primaryOutcome: "working_application",
      role: "checking",
      cwd,
      rawText: JSON.stringify({ ok: true, verdict: "accept", blocking: [] }),
    });
    const parsed = JSON.parse(raw) as { verdict: string; blocking: string[] };
    expect(parsed.verdict).toBe("reject");
    expect(parsed.blocking[0]).toContain("Maker missed");
    expect(parsed.blocking[0]).toContain("real product look");
  });

  test("a missing static page does not fail look for a server-rendered app", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-look-ssr-"));
    directories.push(cwd);
    const raw = await applyProductLookGate({
      primaryOutcome: "working_application",
      role: "checking",
      cwd,
      rawText: JSON.stringify({ verdict: "accept", blocking: [] }),
    });
    expect(JSON.parse(raw)).toMatchObject({ verdict: "accept" });
  });

  test("names the maker on a look bounce without inventing outcome failures", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-look-jobs-"));
    directories.push(cwd);
    await mkdir(path.join(cwd, "public"), { recursive: true });
    await writeFile(path.join(cwd, "public", "index.html"), LOCALHOST_FORM);
    await mkdir(path.join(cwd, ".openfactory"), { recursive: true });
    await writeFile(
      path.join(cwd, ".openfactory", "intent-contract.v1.json"),
      JSON.stringify({
        outcomes: [{ id: "save-entry", statement: "Save a titled note" }],
      }),
    );
    const raw = await applyProductLookGate({
      primaryOutcome: "working_application",
      role: "checking",
      cwd,
      authorProvider: "codex/gpt-5.4",
      rawText: JSON.stringify({ verdict: "accept", blocking: [] }),
    });
    const parsed = JSON.parse(raw) as { verdict: string; blocking: string[] };
    expect(parsed.verdict).toBe("reject");
    expect(parsed.blocking[0]).toContain("Codex missed:");
    expect(parsed.blocking[0]).toContain("real product look");
  });

  test("keeps accept for a designed greeting page without form fields", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-look-hello-"));
    directories.push(cwd);
    await mkdir(path.join(cwd, "public"), { recursive: true });
    await writeFile(
      path.join(cwd, "public", "index.html"),
      `<html><head><title>Hello</title><style>
        html, body { height: 100%; background: #ffffff; color: #1a1a1a; font-family: sans-serif; }
        body { display: flex; justify-content: center; align-items: center; min-height: 100vh; }
        .greeting { font-size: 2rem; }
      </style></head><body><main class="greeting">Hello</main></body></html>`,
    );
    const raw = await applyProductLookGate({
      primaryOutcome: "working_application",
      role: "checking",
      cwd,
      rawText: JSON.stringify({ verdict: "accept", blocking: [] }),
    });
    expect(JSON.parse(raw)).toMatchObject({ verdict: "accept" });
  });

  test("keeps accept when the primary page has CSS and graphics", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-look-ok-"));
    directories.push(cwd);
    await mkdir(path.join(cwd, "public"), { recursive: true });
    await writeFile(
      path.join(cwd, "public", "index.html"),
      '<html><head><style>body{margin:0;font-family:Georgia,serif;background:#111;color:#f4f0e6}header{padding:48px}main{padding:32px;max-width:40rem}label,input,button{font:inherit;display:block;margin-top:12px}button{background:#e8c07a;border:0;padding:12px 20px}</style></head><body><header><img alt="Desk with a notebook" src="/hero.jpg"></header><main><label>Title <input placeholder="Note"></label><button>Save</button></main></body></html>',
    );
    const raw = await applyProductLookGate({
      primaryOutcome: "working_application",
      role: "checking",
      cwd,
      rawText: JSON.stringify({ verdict: "accept", blocking: [] }),
    });
    expect(JSON.parse(raw)).toMatchObject({ verdict: "accept" });
  });

  test("does not rewrite a pull-request checker accept", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-look-pr-"));
    directories.push(cwd);
    expect(
      await applyProductLookGate({
        primaryOutcome: "review_ready_change",
        role: "checking",
        cwd,
        rawText: JSON.stringify({ verdict: "accept", blocking: [] }),
      }),
    ).toContain("accept");
  });

  test("names the maker and retains the checker’s explicitly cited job on a reject", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-look-unnamed-"));
    directories.push(cwd);
    await mkdir(path.join(cwd, "public"), { recursive: true });
    await writeFile(path.join(cwd, "public", "index.html"), LOCALHOST_FORM);
    await mkdir(path.join(cwd, ".openfactory"), { recursive: true });
    await writeFile(
      path.join(cwd, ".openfactory", "intent-contract.v1.json"),
      JSON.stringify({
        outcomes: [{ id: "save-entry", statement: "Save a titled note" }],
      }),
    );
    const raw = await applyProductLookGate({
      primaryOutcome: "working_application",
      role: "checking",
      cwd,
      authorProvider: "codex/gpt-5.4",
      rawText: JSON.stringify({ verdict: "reject", blocking: ["save-entry missing"] }),
    });
    const parsed = JSON.parse(raw) as { verdict: string; blocking: string[] };
    expect(parsed.verdict).toBe("reject");
    expect(parsed.blocking[0]).toBe("Codex missed: save-entry missing");
    expect(parsed.blocking.some((item) => item.includes("real product look"))).toBe(true);
  });

  test("names the maker on an approach bounce without rewriting look", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-look-approach-"));
    directories.push(cwd);
    await mkdir(path.join(cwd, ".openfactory"), { recursive: true });
    await writeFile(
      path.join(cwd, ".openfactory", "intent-contract.v1.json"),
      JSON.stringify({
        outcomes: [{ id: "save-entry", statement: "Save a titled note" }],
      }),
    );
    const raw = await applyProductLookGate({
      primaryOutcome: "working_application",
      role: "approachReview",
      cwd,
      authorProvider: "codex/gpt-5.4",
      rawText: JSON.stringify({ verdict: "reject", blocking: ["persistence not in the plan"] }),
    });
    expect(JSON.parse(raw)).toEqual({
      verdict: "reject",
      blocking: ["Codex missed: persistence not in the plan"],
    });
  });

  test("does not double-prefix a bounce that already named the host", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-look-named-"));
    directories.push(cwd);
    const raw = await applyProductLookGate({
      primaryOutcome: "review_ready_change",
      role: "architectureReview",
      cwd,
      authorProvider: "claude/opus",
      rawText: JSON.stringify({
        verdict: "reject",
        blocking: ["Claude missed save-entry: persistence is not in the plan"],
      }),
    });
    expect(JSON.parse(raw).blocking).toEqual([
      "Claude missed save-entry: persistence is not in the plan",
    ]);
  });

  test("prefers the blocking issue over a long summary when naming the miss", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-look-issue-"));
    directories.push(cwd);
    await mkdir(path.join(cwd, ".openfactory"), { recursive: true });
    await writeFile(
      path.join(cwd, ".openfactory", "intent-contract.v1.json"),
      JSON.stringify({
        outcomes: [
          { id: "save-titled-note", statement: "Save a titled note" },
          { id: "list-saved-notes-on-open", statement: "See saved notes" },
        ],
      }),
    );
    const raw = await applyProductLookGate({
      primaryOutcome: "working_application",
      role: "architectureReview",
      cwd,
      authorProvider: "codex/gpt-5.4",
      rawText: JSON.stringify({
        verdict: "reject",
        blocking: [
          {
            host: "Codex",
            issue: "the /api/notes contract is not pinned",
            summary: "The architecture contract is coherent on ownership.",
          },
        ],
      }),
    });
    expect(JSON.parse(raw).blocking).toEqual([
      {
        host: "Codex",
        issue: "Codex missed: the /api/notes contract is not pinned",
        summary: "The architecture contract is coherent on ownership.",
      },
    ]);
  });
});
