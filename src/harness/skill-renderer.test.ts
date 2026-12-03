import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { nativeStationGoalCommand, renderStationPrompt } from "./skill-renderer.server";
import { HOST_BROWSER_PHASE_1_BLOCKER } from "../execution/host-browser-verification.shared";
import {
  CHECKER_ACCEPT_RECEIPT,
  CHECKER_REJECT_RECEIPT,
  WRITER_OK_RECEIPT,
  WRITER_OK_RECEIPT_JSON,
  WRITER_RECEIPT_CONTINUATION,
} from "./station-receipts.shared";

describe("renderStationPrompt", () => {
  test("requires every station to deliver and verify the complete product path", () => {
    const prompt = renderStationPrompt({
      skill: "Implement the approved change",
      goal: "Ship a complete product",
      structuredOutput: "native",
      authority: "write",
      role: "implementation",
    });

    expect(prompt).toContain("Deliver the complete outcome, not a frontend shell");
    expect(prompt).toContain("backend logic, API integration");
    expect(prompt).toContain("research maintained open-source options");
    expect(prompt).toContain("smallest stack");
    expect(prompt).toContain("Prove the integrated path");
  });

  test.each([
    "../packs/software-application.v1/skills/product-checker.md",
    "../packs/pull-request.v1/skills/product-checker.md",
  ])("actual Checker terminal output permits host envelope before final verdict: %s", (file) => {
    const skill = readFileSync(new URL(file, import.meta.url), "utf8");
    const prompt = renderStationPrompt({
      skill,
      goal: "Calculate a sum",
      structuredOutput: "strict-json",
      authority: "verify",
      role: "checking",
    });
    const terminal = skill.slice(skill.lastIndexOf("When the work is done"));
    expect(terminal).toContain('"needs_host_verification"');
    expect(terminal).toContain("hostVerificationRequest");
    expect(terminal).toContain("After the host supplies evidence");
    expect(terminal).toContain('{"verdict":"accept","blocking":[]}');
    expect(terminal).toContain('{"verdict":"reject","blocking":["…"]}');
    expect(prompt).toContain(terminal);
    expect(prompt).toContain("host_browser_request");
  });

  test.each(["native", "strict-json"] as const)(
    "gives %s discovery the canonical three-key contract and keeps rich brief fields in workspace evidence",
    (structuredOutput) => {
      const prompt = renderStationPrompt({
        skill: "Discover the product",
        goal: "A pantry tracker",
        structuredOutput,
        authority: "read",
        role: "discovery",
        instructions:
          "Decipher the Factory goal into audience, jobs, constraints, and outcomes. Write docs/requirements.md and docs/test-cases.md. Do not write app source.",
      });
      expect(prompt).toContain(".openfactory/intent-contract.v1.json");
      expect(prompt).toContain("revision, originalGoal, and outcomes");
      expect(prompt).toContain("audience, jobs, constraints, assumptions");
      expect(prompt).toContain("Factory goal: A pantry tracker");
      expect(prompt).toContain("\n\nDiscovery goal:\n\n");
      expect(prompt).toContain("Write docs/requirements.md and docs/test-cases.md");
      expect(prompt).not.toContain("\nGoal: ");
      expect(prompt).not.toContain("JSON Schema");
      expect(prompt).toContain(WRITER_OK_RECEIPT_JSON);
    },
  );

  test.each([
    "../packs/software-application.v1/skills/product-discovery.md",
    "../packs/pull-request.v1/skills/scoped-discovery.md",
  ])("keeps the reviewed exact-constraints span byte-exact in %s", (relative) => {
    const skill = readFileSync(new URL(relative, import.meta.url), "utf8");

    expect(skill).toContain("`### Exact constraints (verbatim)`");
    expect(skill).toContain("copy its complete text span byte-for-byte");
    expect(skill).toContain("Do not paraphrase, split, or omit any part of that block.");
  });

  test.each(["native", "strict-json"] as const)(
    "gives %s Design the exact experience receipt after its owned design document",
    (structuredOutput) => {
      const prompt = renderStationPrompt({
        skill: "Design the scoped experience",
        goal: "Preserve the product identity while improving save feedback",
        structuredOutput,
        authority: "read",
        role: "design",
      });

      expect(prompt).toContain("docs/design.md has substantive non-checklist content");
      expect(prompt).toContain(".openfactory/experience-receipt.v1.json");
      expect(prompt).toContain("primaryJourney as a string and exercised as a boolean");
      expect(prompt).not.toContain(WRITER_OK_RECEIPT_JSON);
    },
  );

  test("renders Software application Design without the generic writer receipt", () => {
    const skill = readFileSync(
      new URL("../packs/software-application.v1/skills/experience-design.md", import.meta.url),
      "utf8",
    );
    const prompt = renderStationPrompt({
      skill,
      goal: "Improve save feedback without changing the product identity",
      structuredOutput: "native",
      authority: "read",
      role: "design",
    });

    expect(prompt).toContain("primaryJourney");
    expect(prompt).toContain("exercised");
    expect(prompt).toContain("substantive non-checklist content");
    expect(prompt).not.toContain(WRITER_OK_RECEIPT_JSON);
    expect(prompt).not.toContain("skills/receipts/writer.ok.json");
  });

  test("tells stations to tick the visible docs checklist then send the receipt", () => {
    const prompt = renderStationPrompt({
      skill: "Discover the product",
      goal: "A pantry tracker",
      structuredOutput: "native",
      authority: "read",
      role: "discovery",
      instructions:
        "Decipher the Factory goal into audience, jobs, constraints, and outcomes. Write docs/requirements.md and docs/test-cases.md. Do not write app source.",
    });
    expect(prompt).toContain("A visible ## Checklist for this role is already on the docs/ page");
    expect(prompt).toContain("Do not hide the checklist under .openfactory");
    expect(prompt).toContain("the last message is the receipt — not the checklist");
    expect(prompt).toContain(WRITER_OK_RECEIPT_JSON);
  });

  test.each(["native", "strict-json"] as const)(
    "gives %s Approach a canonical file contract and an exact JSON final-result requirement",
    (structuredOutput) => {
      const prompt = renderStationPrompt({
        skill: "Plan the change",
        goal: "Make provider recovery visible",
        structuredOutput,
        authority: "read",
        role: "approach",
      });

      expect(prompt).toContain(".openfactory/approach.v1.json");
      expect(prompt).toContain("positive revision_number");
      expect(prompt).toContain("implementation_sequence");
      expect(prompt).toContain("verification_strategy.required_checks");
      expect(prompt).toContain("blocking");
      expect(prompt).not.toContain("requestsToGovernor");
      expect(prompt).toContain("\n\nPlan goal:\n\n");
      expect(prompt).toContain(WRITER_OK_RECEIPT_JSON);
      expect(prompt).toContain("A markdown-fenced copy of that same object is accepted.");
      expect(prompt).not.toContain("Do not use markdown fences");
      expect(prompt).not.toContain("JSON Schema");
    },
  );

  test("tells every station to continue past missing upstream material, not route a request", () => {
    const prompt = renderStationPrompt({
      skill: "Write the module",
      goal: "Start without crashing",
      structuredOutput: "native",
    });
    expect(prompt).not.toContain("Governor routes");
    expect(prompt).not.toContain("put that request in the JSON");
    expect(prompt).toContain(
      "If one is missing or incomplete, do not wait for it and do not ask another station or the human.",
    );
    expect(prompt).toContain("write what you need yourself");
    expect(prompt).toContain("Your last message is still only your receipt.");
  });

  test("lists every earlier station with its state, files and summary", () => {
    const prompt = renderStationPrompt({
      skill: "Write the module",
      goal: "A pantry tracker",
      structuredOutput: "native",
      authority: "write",
      role: "implementation",
      earlierStations: [
        {
          stationId: "station_discovery",
          role: "discovery",
          name: "Discovery",
          state: "finished",
          verdict: "ok",
          leaves: [".openfactory/intent-contract.v1.json", "docs/requirements.md"],
        },
        {
          stationId: "station_research",
          role: "research",
          state: "finished",
          verdict: "ok",
          leaves: [".openfactory/component-research.v1.json", "docs/research.md"],
          missing: ["docs/research.md"],
        },
        {
          stationId: "station_design",
          role: "design",
          state: "failed",
          reason: "Design must write docs/design.md",
        },
        { stationId: "station_visual", role: "visualReview", state: "canceled" },
        {
          stationId: "station_architectureReview",
          role: "architectureReview",
          state: "finished",
          verdict: "reject",
          summary: "unowned app.js",
          changed: ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts", "f.ts", "g.ts", "h.ts"],
        },
      ],
    });
    const block = prompt.slice(prompt.indexOf("Earlier stations"));
    expect(block).toContain(
      "- Discovery (station_discovery): finished — do not wait for it or redo it. Leaves .openfactory/intent-contract.v1.json, docs/requirements.md. Receipt: ok.",
    );
    expect(block).toContain(
      "Leaves .openfactory/component-research.v1.json, docs/research.md (missing).",
    );
    expect(block).toContain(
      "- design (station_design): did not finish: Design must write docs/design.md. Nothing else is recorded for it.",
    );
    expect(block).toContain(
      "- visualReview (station_visual): skipped. Nothing else is recorded for it.",
    );
    expect(block).toContain("Changed a.ts, b.ts, c.ts, d.ts, e.ts, f.ts (+2 more).");
    expect(block).toContain("Receipt: reject. Summary: unowned app.js");
  });

  test("caps the earlier stations block and keeps the newest", () => {
    const prompt = renderStationPrompt({
      skill: "Check",
      goal: "A pantry tracker",
      structuredOutput: "native",
      earlierStations: Array.from({ length: 15 }, (_, index) => ({
        stationId: `station_${index}`,
        role: "implementation",
        state: "finished" as const,
      })),
    });
    expect(prompt).toContain("- 3 older stations not listed.");
    expect(prompt).not.toContain("(station_2)");
    expect(prompt).toContain("(station_3)");
    expect(prompt).toContain("(station_14)");
  });

  test("only a reviewing station is told to name and bounce a maker", () => {
    const intentBrief = "Original jobs from the start:\n- save: Save a note. Evidence: Kept";
    const author = renderStationPrompt({
      skill: "Write the architecture",
      goal: "A journal",
      structuredOutput: "native",
      authority: "read",
      role: "architecture",
      intentBrief,
    });
    expect(author).toContain("- save: Save a note.");
    expect(author).not.toContain("Name that host");
    const checker = renderStationPrompt({
      skill: "Check the product",
      goal: "A journal",
      structuredOutput: "native",
      authority: "verify",
      role: "checking",
      intentBrief,
    });
    expect(checker).toContain(
      "Name that host (Claude, Codex, or Cursor) in blocking[] and bounce.",
    );
  });

  test("tells writers to put files on disk before the JSON receipt", () => {
    const prompt = renderStationPrompt({
      skill: "Write the module",
      goal: "Start without crashing",
      structuredOutput: "strict-json",
      authority: "write",
    });
    expect(prompt).toContain("Write the required files to this working directory first.");
    expect(prompt).toContain(
      "The JSON object is a receipt after those files exist, not a substitute.",
    );
    expect(prompt).toContain(WRITER_OK_RECEIPT_JSON);
    expect(prompt).toContain("A markdown-fenced copy of that same object is accepted.");
    expect(prompt).toContain(
      "automated tests named in docs/test-cases.md or openwiki/test-cases.md",
    );
  });

  test("tells product stations to ship usable software, not a decorative shell", () => {
    const prompt = renderStationPrompt({
      skill: "Write the module",
      goal: "A freelance tracker",
      structuredOutput: "native",
      authority: "write",
    });
    expect(prompt).toContain("usable software product a stranger can operate");
    expect(prompt).toContain("named intent outcomes and their test cases");
    expect(prompt).not.toContain("Ordinary product chrome");
    expect(prompt).toContain("Health JSON is not the product UI.");
    expect(prompt).toContain("The visual direction must fit the user's audience");
    expect(prompt).toContain("No fixed palette, font, hero, card grid, or illustration");
    expect(prompt).toContain("Do not randomize colors");
    expect(prompt).toContain("not only the accent color");
    expect(prompt).toContain("no style is forbidden");
    expect(prompt).toContain("docs/design.md or openwiki/design.md");
  });

  test("keeps commodity research off the product-usability bar", () => {
    const prompt = renderStationPrompt({
      skill: "Investigate libraries",
      goal: "A freelance tracker",
      structuredOutput: "native",
      authority: "network_read",
    });
    expect(prompt).not.toContain("Health JSON is not the product UI.");
  });

  test("tells checkers to catch the maker against user intent", () => {
    const prompt = renderStationPrompt({
      skill: "Review the change",
      goal: "A freelance tracker",
      structuredOutput: "strict-json",
      authority: "verify",
      role: "checking",
    });
    expect(prompt).toContain(
      "user's stated outcomes and docs/test-cases.md or openwiki/test-cases.md",
    );
    expect(prompt).toContain("different model from the maker");
    expect(prompt).toContain("wide desktop viewport and a compact mobile viewport");
    expect(prompt).toContain("visual_inspection_unavailable");
    expect(prompt).toContain("Name the Maker provider");
    expect(prompt).toContain("correction loop");
    expect(prompt).toContain("original goal, not only the Maker's interpretation");
    expect(prompt).toContain("personal palette preferences are not blockers");
    expect(prompt).toContain("a visible mismatch, or a usability defect");
    expect(prompt).toContain("never fail an otherwise fitting design");
    expect(prompt).toContain(
      "reviewers evaluate this rationale, they do not author or overwrite it",
    );
    expect(prompt).not.toContain("compare two plausible directions");
  });

  test.each(["native", "strict-json"] as const)(
    "gives %s product Checkers the authoritative host-request wire contract",
    (structuredOutput) => {
      const prompt = renderStationPrompt({
        skill: "Check the captured app",
        goal: "Keep tasks after reload",
        structuredOutput,
        authority: "verify",
        role: "checking",
        instructions: "Verdict only. Do not author product files.",
      });
      expect(prompt).toContain("Factory goal: Keep tasks after reload");
      expect(prompt).toContain("\n\nCheck goal:\n\n");
      expect(prompt).toContain("Verdict only. Do not author product files.");
      expect(prompt).not.toContain("JSON Schema");
      expect(prompt).not.toContain("Do not send the accept receipt in that phase.");
      expect(prompt).toContain(
        "When requesting host evidence, the last message is the Phase 1 envelope",
      );
      expect(prompt).toContain("schemaVersion 1");
      expect(prompt).toContain("kind host_browser_request");
      expect(prompt).toContain("docs/test-cases.md");
      expect(prompt).toContain("expect_visible");
      expect(prompt).toContain("not expect");
      expect(prompt).toContain("fill carries value");
      expect(prompt).toContain("expect_text carries contains");
      expect(prompt).toContain("expect_checked carry equals");
      expect(prompt).toContain(
        "expect_checked and expect_enabled require a JSON boolean in equals",
      );
      expect(prompt).toContain('"equals":true');
      expect(prompt).toContain('"equals":false');
      expect(prompt).toContain('not "equals":"true" or "equals":"false"');
      expect(prompt).toContain('{"action":"expect_url_path","equals":"/"}');
      expect(prompt).toContain('Do not use a "path" key');
      expect(prompt).toContain("Do not put value on expect_text or expect_checked");
      expect(prompt).toContain("or region");
      expect(prompt).toContain("not generic or list");
      expect(prompt).toContain("Each scenario has id, outcomeId, title, viewport, and steps");
      expect(prompt).toContain(JSON.stringify(CHECKER_ACCEPT_RECEIPT));
      expect(prompt).toContain(JSON.stringify(CHECKER_REJECT_RECEIPT));
      expect(prompt).toContain("Use wide or compact, not pixel dimensions");
      expect(prompt).toContain("one approved outcomeId per scenario");
      expect(prompt).toContain("Every scenario starts at / in a fresh isolated browser page");
      expect(prompt).toContain("No DOM or browser storage from another scenario is available");
      expect(prompt).toContain("Create every prerequisite inside that scenario");
      expect(prompt).toContain("reload, and assert it again within the same scenario");
      expect(prompt).toContain(
        "Visibility proves presence, not that a checkbox changed or data persisted",
      );
      expect(prompt).toContain("Do not fabricate targets or interactions for documentation");
      expect(prompt).toContain("browser-observable approved outcome");
      expect(prompt).toContain("at most 16 steps per scenario");
      expect(prompt).toContain("at most 32 steps across the entire request");
      expect(prompt).toContain("2 to 6 scenarios");
      expect(prompt).toContain("IDs and test_id values are 1 to 80 characters");
      expect(prompt).toContain("test_id matches only an observed data-testid attribute");
      expect(prompt).toContain("an HTML id requires by: id");
      expect(prompt).toContain("by: text for an observed exact visible sentence or number");
      expect(prompt).toContain("letters, digits, _, ., :, or -");
      expect(prompt).toContain("titles, role names, and expect_text contains are 1 to 160");
      expect(prompt).toContain("fill values, expected values, and URL paths are at most 256");
      expect(prompt).toContain(JSON.stringify(HOST_BROWSER_PHASE_1_BLOCKER));
      expect(prompt).toContain("Do not append to or replace that issue text");
      expect(prompt).not.toContain("explain the actual evidence gap");
      expect(prompt).toContain("Flattened by/role/name on the step is accepted");
      expect(prompt).toContain("A host receipt is evidence, not acceptance");
    },
  );

  test.each([
    { authority: "write", role: "implementation" },
    { authority: "verify", role: "architectureReview" },
  ] as const)("does not offer host browser execution to $role", ({ authority, role }) => {
    const prompt = renderStationPrompt({
      skill: "Work on the contract",
      goal: "A task list",
      structuredOutput: "native",
      authority,
      role,
    });
    expect(prompt).not.toContain("Host browser request JSON Schema:");
    expect(prompt).not.toContain("JSON Schema");
  });

  test.each([
    "../packs/pull-request.v1/skills/product-checker.md",
    "../packs/software-application.v1/skills/product-checker.md",
    "../packs/app-maker-checker.v1/skills/app-checker.md",
  ])("Checker skills request bounded host evidence and retain the final verdict: %s", (file) => {
    const skill = readFileSync(new URL(file, import.meta.url), "utf8");
    expect(skill).toContain('verdict: "needs_host_verification"');
    expect(skill).toContain("hostVerificationRequest");
    expect(skill).toContain("visual_inspection_unavailable");
    expect(skill).toMatch(
      /approved intent outcome IDs|outcome ID from the canonical intent contract/,
    );
    expect(skill).toContain("fresh final");
    expect(skill).toMatch(/host (pass|evidence)/i);
    expect(skill).toMatch(/(?:Never (?:provide|include)|Do not supply) (?:a )?URL/);
    expect(skill).toContain("expect_visible");
    expect(skill).toContain("schemaVersion");
    expect(skill).toContain("host_browser_request");
    expect(skill).not.toContain("fill/click/reload/expect steps");
  });

  test("Simple app Phase 1 requests Host-owned browser evidence without requiring a private browser", () => {
    const skill = readFileSync(
      new URL("../packs/app-maker-checker.v1/skills/app-checker.md", import.meta.url),
      "utf8",
    );
    const prompt = renderStationPrompt({
      skill,
      goal: "Keep tasks after reload",
      structuredOutput: "strict-json",
      authority: "verify",
      role: "checking",
      goalScope: "app_checker_phase_1",
      intentBrief: "Verify the primary interaction and both viewport classes.",
    });
    expect(skill).toContain('{"action":"expect_url_path","equals":"/"}');
    expect(skill).toContain("Do not use a `path` key");
    expect(skill).toContain("expect_checked and expect_enabled require a JSON boolean in equals");
    expect(skill).toContain('"equals":true');
    expect(skill).toContain('"equals":false');
    expect(skill).toContain('not `"equals":"true"` or `"equals":"false"`');
    expect(prompt).toContain("Phase 1 — inspect and request host evidence");
    expect(prompt).toContain("Begin with read or shell tools in the assigned directory");
    expect(prompt).toContain(
      "Do not mark every outcome failed merely because you have not inspected it",
    );
    expect(prompt).toContain("attempt the read and report the actual operation and error");
    expect(prompt).toContain("Only the host's source-bound receipt proves the browser behavior");
    expect(prompt).toContain("Phase 2 — review the host receipt");
    expect(prompt).toContain(
      "If your station context includes a host receipt, go straight to Phase 2",
    );
    expect(prompt).toContain("Do not claim your browser was unavailable if it worked");
    expect(prompt).not.toContain("start the real app and inspect it in a browser");
    expect(prompt).not.toContain(
      "Exercise the primary interaction and inspect at least one empty or error state",
    );
    expect(prompt).toContain(
      "Do not launch a browser, CDP, Playwright, or desktop automation in Phase 1.",
    );
    expect(prompt).toContain("Host-owned checks are pending evidence, not Maker defects.");
    expect(prompt).not.toContain(
      "Name that host (Claude, Codex, or Cursor) in blocking[] and bounce.",
    );
    expect(skill).not.toContain(
      "Until a host receipt is in this station context, the last message is the Phase 1 envelope",
    );
    expect(prompt).toContain(
      "A host-controlled receipt for this captured artifact is still required",
    );
    expect(prompt).not.toContain('On success, return `verdict: "accept"`');
    expect(prompt).not.toContain(
      "If browser inspection is unavailable only in this checker environment",
    );
    expect(prompt).not.toContain("JSON Schema");
    expect(prompt).toContain(
      "Complete Phase 1 only with either a requirement-backed reject receipt or a valid needs_host_verification envelope.",
    );
    expect(prompt).toContain("Leave every receipt-dependent verification checklist item pending.");
    expect(prompt).toContain("Their pending state alone is not a product defect");
    expect(prompt).toContain("Do not ask the Maker to tick those rows");
    expect(prompt).toContain("Reject unsupported claims that these checks already passed");
    expect(prompt).toContain("schemaVersion 1");
    expect(prompt).toContain("kind host_browser_request");
    expect(prompt).toContain("expect_visible");
    expect(prompt).toContain("not expect");
    expect(prompt).toContain("fill carries value");
    expect(prompt).toContain("expect_text carries contains");
    expect(prompt).toContain(
      "The envelope has only `verdict`, `blocking`, and `hostVerificationRequest`",
    );
    expect(prompt).not.toContain("fill/click/reload/expect steps");
    expect(prompt).toContain("Use wide or compact, not pixel dimensions");
  });

  test("Simple app Phase 2 scope consumes the immutable receipt without requesting host evidence again", () => {
    const prompt = renderStationPrompt({
      skill: "Review the supplied host receipt.",
      goal: "Keep tasks after reload",
      structuredOutput: "strict-json",
      authority: "verify",
      role: "checking",
      goalScope: "app_checker_phase_2",
      resumeNote: "Host browser evidence is available in receipt.v1.json.",
    });

    expect(prompt).toContain("The supplied host receipt is immutable evidence.");
    expect(prompt).toContain("Tick only verification checklist items supported by that receipt");
    expect(prompt).toContain("Never request host verification again.");
    expect(prompt).not.toContain("Their pending state alone is not a product defect");
    expect(prompt).toContain(
      "Review the supplied Host receipt, screenshots, and existing source, test, and documentation evidence.",
    );
    expect(prompt).toContain(
      "Do not start or restart the app, launch a browser, CDP, or Playwright, or rerun UI scenarios.",
    );
    expect(prompt).toContain("a Host pass does not require acceptance");
    expect(prompt).not.toContain("start the real app and inspect it in a browser");
    expect(prompt).toContain(JSON.stringify(CHECKER_ACCEPT_RECEIPT));
    expect(prompt).toContain(JSON.stringify(CHECKER_REJECT_RECEIPT));
    expect(prompt).not.toContain("When requesting host visual verification");
    expect(prompt).not.toContain("kind host_browser_request");
  });

  test.each([
    "../packs/pull-request.v1/skills/product-checker.md",
    "../packs/software-application.v1/skills/product-checker.md",
    "../packs/app-maker-checker.v1/skills/app-checker.md",
  ])("terminal Checker skills separate blockers from tracked follow-ups: %s", (file) => {
    const skill = readFileSync(new URL(file, import.meta.url), "utf8");
    expect(skill).toContain("requirement-backed failures");
    expect(skill).toContain("optional polish, alternative ideas");
    expect(skill).toContain("Non-blocking follow-ups do not waive a required gate");
  });

  test.each([
    "../packs/pull-request.v1/skills/implementation.md",
    "../packs/software-application.v1/skills/implementation.md",
    "../packs/app-maker-checker.v1/skills/app-maker.md",
  ])("product writers change approach on a bounded repair instead of looping: %s", (file) => {
    const skill = readFileSync(new URL(file, import.meta.url), "utf8");
    expect(skill).toContain("inspect the failed behavior and the prior approach");
    expect(skill).toContain("materially different in implementation or evidence");
    expect(skill).toContain("do not repeat the same fix");
  });

  test("does not tell architecture reviewers to bounce missing application source", () => {
    const prompt = renderStationPrompt({
      skill: "Review the contract",
      goal: "A freelance tracker",
      structuredOutput: "strict-json",
      authority: "verify",
      role: "architectureReview",
    });
    expect(prompt).not.toContain(
      "user's stated outcomes and docs/test-cases.md or openwiki/test-cases.md",
    );
    expect(prompt).not.toContain("A green host check that misses those jobs is a fail.");
  });

  test.each([
    ["architecture", "Copy this exact value into architecture-contract.v1.json"],
    ["architectureReview", "Compare architecture-contract.v1.json with this exact value"],
  ])(
    "gives %s the server-approved intent digest without asking it to hash a file",
    (role, copy) => {
      const digest = `sha256:${"ab".repeat(32)}`;
      const prompt = renderStationPrompt({
        skill: "Handle the architecture contract",
        goal: "A freelance tracker",
        structuredOutput: "strict-json",
        authority: role === "architecture" ? "read" : "verify",
        role,
        intentDigest: digest,
      });

      expect(prompt).toContain(`Approved intent digest: ${digest}.`);
      expect(prompt).toContain(copy);
      expect(prompt).toContain("Do not");
      expect(prompt).toContain("formatted workspace");
    },
  );

  test("does not expose the intent digest instruction to unrelated stations", () => {
    const prompt = renderStationPrompt({
      skill: "Build the app",
      goal: "A freelance tracker",
      structuredOutput: "native",
      authority: "write",
      role: "implementation",
      intentDigest: `sha256:${"ab".repeat(32)}`,
    });

    expect(prompt).not.toContain("Approved intent digest:");
    expect(prompt).not.toContain("architecture-contract.v1.json");
  });

  test("puts the original jobs on the checker prompt", () => {
    const prompt = renderStationPrompt({
      skill: "Review the change",
      goal: "A freelance tracker",
      structuredOutput: "strict-json",
      authority: "verify",
      role: "checking",
      intentBrief: "Original jobs from the start:\n- save-entry: Save a note.",
    });
    expect(prompt).toContain("Original jobs from the start:");
    expect(prompt).toContain("save-entry: Save a note.");
  });

  test("HTTP module writers keep their paths and skip tests and product-look instructions", () => {
    const prompt = renderStationPrompt({
      skill: "Write the module",
      goal: "A shloka reader",
      structuredOutput: "native",
      authority: "write",
      writeScopes: ["src", "server.mjs", "package.json"],
      moduleBrief: "This station is module backend. Responsibility: HTTP process.",
    });
    expect(prompt).toContain("This station is module backend.");
    expect(prompt).toContain("Write only these paths: src, server.mjs, package.json.");
    expect(prompt).toContain("an empty public/ here is expected");
    expect(prompt).not.toContain(
      "automated tests named in docs/test-cases.md or openwiki/test-cases.md",
    );
    expect(prompt).not.toContain("The visual direction must fit");
  });

  test("UI module writers own public/ and tests/ and leave the HTTP process", () => {
    const prompt = renderStationPrompt({
      skill: "Write the module",
      goal: "A shloka reader",
      structuredOutput: "native",
      authority: "write",
      writeScopes: ["public", "tests"],
    });
    expect(prompt).toContain("Write only these paths: public, tests.");
    expect(prompt).toContain("Leave the HTTP process to the backend module.");
    expect(prompt).toContain(
      "automated tests named in docs/test-cases.md or openwiki/test-cases.md",
    );
    expect(prompt).toContain("The visual direction must fit");
    expect(prompt).not.toContain("Do not write tests/.");
  });

  test.each([
    "An incident console for on-call engineers: dense, fast triage without decorative imagery",
    "An editorial music archive for collectors: expressive browsing and artist stories",
    "Keep our existing monochrome brand and improve the checkout error state",
  ])("keeps each brief authoritative without injecting a stock skin: %s", (goal) => {
    const prompt = renderStationPrompt({
      skill: "Build",
      goal,
      structuredOutput: "native",
      authority: "write",
    });
    expect(prompt).toContain(`Factory goal: ${goal}`);
    expect(prompt).toContain("preserve an existing product's visual language");
    expect(prompt).toContain("The visual direction must fit the user's audience");
    expect(prompt).not.toMatch(
      /#[0-9a-f]{3,8}\b|font-family:|header\/main layout|photography or a large original graphic/i,
    );
  });

  test.each([
    "../packs/app-maker-checker.v1/skills/app-maker.md",
    "../packs/software-application.v1/skills/experience-design.md",
  ])("design owners compare meaningful directions without overriding a brand: %s", (file) => {
    const skill = readFileSync(new URL(file, import.meta.url), "utf8");
    const prompt = renderStationPrompt({
      skill,
      goal: "Help warehouse staff identify stock discrepancies quickly",
      structuredOutput: "native",
      authority: "write",
    });
    expect(prompt).toContain("at least three of composition, density, typography");
    expect(prompt).toContain("two accent-color swaps do not count");
    expect(prompt).toContain("the user need it serves and a tradeoff");
    expect(prompt).toContain("without inventing alternatives to override it");
    expect(prompt).toContain("job-specific visual or interaction decision");
    expect(prompt).not.toMatch(/#[0-9a-f]{3,8}\b|font-family:/i);
  });

  test("Simple app Maker and Checker require verbatim attached-source citations", () => {
    const maker = readFileSync(
      new URL("../packs/app-maker-checker.v1/skills/app-maker.md", import.meta.url),
      "utf8",
    );
    const checker = readFileSync(
      new URL("../packs/app-maker-checker.v1/skills/app-checker.md", import.meta.url),
      "utf8",
    );

    expect(maker).toContain("Every path in the managed `### Attached requirement files` block");
    expect(maker).toContain("Cite each path verbatim in `docs/design.md`");
    expect(maker).toContain("state its relevance");
    expect(checker).toContain("Require `docs/design.md` itself to cite each path verbatim");
    expect(checker).toContain("Reject any omission, basename, `specs/` alias");
    for (const skill of [maker, checker]) {
      expect(skill).toContain("If no managed attachment list is supplied, do not invent one.");
      expect(skill).toContain(
        "Use the managed Game Plan source path as given; it is not an attachment alias.",
      );
    }
  });

  test.each([
    "../packs/app-maker-checker.v1/skills/app-architecture.md",
    "../packs/app-maker-checker.v1/skills/app-architecture-checker.md",
  ])("app architecture skills use the prompt-supplied canonical digest: %s", (file) => {
    const skill = readFileSync(new URL(file, import.meta.url), "utf8");
    expect(skill).toContain("prompt");
    expect(skill).toContain("exact");
    expect(skill).toMatch(/do not hash|never hash/i);
  });

  test.each([
    { role: "design", stationId: "station_design", keyword: "Design" },
    { role: "architecture", stationId: "station_architecture", keyword: "Architecture" },
    { role: "implementation", stationId: "station_maker", keyword: "Implementation" },
    { role: "integration", stationId: "station_integration", keyword: "Integration" },
    { role: "checking", stationId: "station_checker", keyword: "Check" },
    { role: "documentation", stationId: "station_documentation", keyword: "Handoff" },
  ] as const)(
    "labels $role as $keyword goal, not a bare Goal line",
    ({ role, stationId, keyword }) => {
      const prompt = renderStationPrompt({
        skill: "Work the station",
        goal: "A pantry tracker",
        structuredOutput: "native",
        role,
        stationId,
        instructions: "Do the station charge.",
      });
      expect(prompt).toContain(`Factory goal: A pantry tracker`);
      expect(prompt).toContain(`\n\n${keyword} goal:\n\n`);
      expect(prompt).toContain("Do the station charge.");
      expect(prompt).not.toContain("\nGoal: ");
      expect(prompt).not.toContain("Factory Builder instructions:");
    },
  );

  test.each(["app-maker-checker.v1", "software-application.v1", "pull-request.v1"] as const)(
    "bundled %s receipts match the shared objects",
    (pack) => {
      const root = new URL(`../packs/${pack}/skills/receipts/`, import.meta.url);
      expect(JSON.parse(readFileSync(new URL("writer.ok.json", root), "utf8"))).toEqual(
        WRITER_OK_RECEIPT,
      );
      expect(JSON.parse(readFileSync(new URL("checker.accept.json", root), "utf8"))).toEqual(
        CHECKER_ACCEPT_RECEIPT,
      );
      expect(JSON.parse(readFileSync(new URL("checker.reject.json", root), "utf8"))).toEqual(
        CHECKER_REJECT_RECEIPT,
      );
    },
  );

  test.each(["app-maker-checker.v1", "software-application.v1", "pull-request.v1"] as const)(
    "every %s skill names its owned receipt contract",
    (pack) => {
      const dir = new URL(`../packs/${pack}/skills/`, import.meta.url);
      const files = readdirSync(dir).filter((name) => name.endsWith(".md"));
      expect(files.length).toBeGreaterThan(0);
      for (const name of files) {
        const skill = readFileSync(new URL(name, dir), "utf8");
        if (name === "experience-design.md") {
          expect(skill).toContain(".openfactory/experience-receipt.v1.json");
          expect(skill).toContain("`primaryJourney` as a string and `exercised` as a boolean");
        } else {
          // The receipt files live in the pack, not the station's workspace: name the object inline.
          expect(skill, name).not.toContain("skills/receipts/");
          expect(skill, name).toMatch(/`\{"ok":true\}`|`\{"verdict":"accept","blocking":\[\]\}`/);
        }
      }
    },
  );

  test("Codex stations get a native /goal command from the station objective", () => {
    expect(
      nativeStationGoalCommand({
        provider: "codex/gpt-5.5",
        goal: "Create the webpage",
        instructions: "Write docs/design.md for the primary journey",
        role: "design",
        stationId: "station_design",
        goalScope: "station",
      }),
    ).toBe("/goal Design goal: Write docs/design.md for the primary journey");
    expect(
      nativeStationGoalCommand({
        provider: "claude/opus",
        goal: "Create the webpage",
        instructions: "Write docs/design.md",
        role: "design",
        stationId: "station_design",
      }),
    ).toBe("/goal Design goal: Write docs/design.md");
    for (const provider of ["opencode/opencode/deepseek-v4-flash", "cursor/composer-2.5"]) {
      expect(
        nativeStationGoalCommand({
          provider,
          goal: "Create the webpage",
          instructions: "Write docs/design.md",
          role: "design",
          stationId: "station_design",
        }),
      ).toBeNull();
    }
  });

  test("the Simple app Maker goal ends at its owned handoff while Host evidence stays pending", () => {
    const instructions =
      "Fix the approved app and keep the complete acceptance checklist, including Host/browser rows.";
    const native = nativeStationGoalCommand({
      provider: "claude/claude-haiku-4-5",
      goal: "Approved complete product",
      instructions,
      role: "implementation",
      goalScope: "app_maker",
    });
    expect(native).toContain("Maker-owned");
    expect(native).toContain("required local checks pass");
    expect(native).toContain("every Maker-owned checklist item is actually satisfied");
    expect(native).toContain("writer receipt");
    expect(native).toContain("If Checker findings are supplied, address them");
    expect(native).toContain("An initial build does not require Checker findings");
    expect(native).toContain("Host/browser receipts are not prerequisites for this handoff");
    expect(native).toContain("Host/browser");
    expect(native).toContain("pending");
    expect(native).not.toContain(instructions);
    const ordinary = renderStationPrompt({
      skill: readFileSync(
        new URL("../packs/app-maker-checker.v1/skills/app-maker.md", import.meta.url),
        "utf8",
      ),
      goal: "Approved complete product",
      instructions,
      structuredOutput: "strict-json",
      authority: "write",
      role: "implementation",
      goalScope: "app_maker",
    });
    expect(ordinary).toContain(instructions);
    expect(ordinary).toContain("Preserve Host/browser and independent-review checklist rows");
    expect(ordinary).toContain("each Then names a workspace-relative tests/ file");
    expect(ordinary).toContain("test plan, not execution evidence");
    expect(ordinary).toContain("automated tests for Maker-owned outcomes");
    expect(ordinary).toContain(
      "The Host executes the real browser and viewport checks after this handoff",
    );
    expect(ordinary).not.toContain("Write the automated tests named in docs/test-cases.md");
    expect(ordinary).not.toContain("correct mismatches before handoff");
    expect(ordinary).toContain(
      "After the Maker handoff, the Host verifies the actual wide and compact views",
    );
    expect(ordinary).toContain(
      "exercise the real local start/request flow before your Maker receipt",
    );
    expect(ordinary).toContain(WRITER_OK_RECEIPT_JSON);
  });

  test("app Checker native goals define review completion independently from product delivery", () => {
    const instructions = "Use the configured review lens. Tick the build checklist as items land.";
    const goal = "Keep tasks after reload";
    expect(
      nativeStationGoalCommand({
        provider: "claude/opus",
        goal,
        instructions,
        role: "checking",
        stationId: "station_checking",
        goalScope: "app_checker_phase_1",
      }),
    ).toBe(
      "/goal Check goal: Complete the Phase 1 review when the last message is one valid requirement-backed reject receipt or one valid needs_host_verification request covering the approved outcomes. Either result completes the review; the product does not have to pass. Read the captured files with available tools before returning a verdict, without authoring product files. Only observed requirement failures justify rejection. Leave receipt-dependent verification items pending.",
    );
    expect(
      nativeStationGoalCommand({
        provider: "codex/gpt-5.5",
        goal,
        instructions,
        role: "checking",
        stationId: "station_checking",
        goalScope: "app_checker_phase_2",
      }),
    ).toBe(
      "/goal Check goal: Complete the Phase 2 review when the last message is one fresh evidence-backed final accept or reject receipt. A justified rejection completes the review even when the Host receipt failed or product outcomes remain unmet. Review the supplied immutable Host receipt, screenshots, and retained source, tests, and documentation without authoring product files. Do not start or restart the app or launch a browser, CDP, or Playwright. Never request Host verification again. Do not keep reviewing merely to obtain a passing product. Never mark unsupported product checks passed.",
    );
    const prompt = renderStationPrompt({
      skill: "Independent App Checker",
      goal,
      instructions,
      role: "checking",
      authority: "verify",
      structuredOutput: "strict-json",
      goalScope: "app_checker_phase_2",
    });
    expect(prompt).toContain(`Factory goal: ${goal}`);
    expect(prompt).toContain(instructions);
    expect(prompt).toContain("The supplied host receipt is immutable evidence.");
    expect(prompt).toContain("Reject if the retained evidence is incomplete");
  });

  test("writer receipt continuation sends writer.ok.json, not a nonempty JSON receipt", () => {
    expect(WRITER_RECEIPT_CONTINUATION).toContain(WRITER_OK_RECEIPT_JSON);
    expect(WRITER_RECEIPT_CONTINUATION).toContain(
      "A markdown-fenced copy of that same object is accepted.",
    );
    expect(WRITER_RECEIPT_CONTINUATION).not.toContain("nonempty JSON receipt");
  });
});
