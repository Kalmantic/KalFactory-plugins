import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { resolveOpenkalsHostCheckout } from "../openkals-checkout-path";
import { afterEach, describe, expect, test } from "vitest";
import { installedChromeBinary } from "./chrome-cdp-page.server";
import {
  runHostBrowserVerification,
  validateStampedHostBrowserVerification,
  type HostBrowserVerificationResult,
} from "./host-browser-verification.server";
import { createFileHostBrowserEvidenceStore } from "./host-browser-evidence-store.server";
import {
  hostBrowserRequestDigest,
  type HostBrowserRequestV1,
  type HostBrowserScenarioV1,
  type HostBrowserStepV1,
  type HostBrowserTargetV1,
} from "./host-browser-verification.shared";

const { PNG } = createRequire(
  path.join(
    resolveOpenkalsHostCheckout(fileURLToPath(new URL("../../", import.meta.url))),
    "package.json",
  ),
)("pngjs");

const directories: string[] = [];
const CAPTURE_DIGEST = "a".repeat(40);

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe.skipIf(!installedChromeBinary())("Host browser verification local boundary", () => {
  test("failed text before a click records the exact target and hint while leaving that click unexecuted", async () => {
    const text = "Click the button above to increment the counter.";
    const { cwd, request } = await disposableHtmlFixture(
      `<main><div id="counterValue">0</div><div class="empty-state" data-empty-state><strong>Get started:</strong> ${text}</div><button onclick="fetch('/hydrated-data')">Add one</button></main>`,
      [
        scenario(
          "missing-exact-text",
          "wide",
          { action: "expect_text", target: { by: "text", value: text }, contains: text },
          { action: "click", target: role("button", "Add one") },
        ),
        scenario(
          "wrong-text-on-counter",
          "compact",
          {
            action: "expect_text",
            target: { by: "id", value: "counterValue" },
            contains: "Get started",
          },
          { action: "click", target: role("button", "Add one") },
        ),
        scenario(
          "missing-marker-id",
          "wide",
          { action: "expect_visible", target: { by: "id", value: "empty-state" } },
          { action: "click", target: role("button", "Add one") },
        ),
      ],
    );
    const result = await verify(cwd, request, "failed-before-click");
    expect(result.receipt.status).toBe("failed");
    const [missing, mismatch, marker] = result.receipt.scenarios;
    expect(missing?.observations).toHaveLength(1);
    expect(missing?.observations[0]?.detail).toContain(
      `Unique full visible text: "Get started: ${text}"`,
    );
    expect(missing?.observations[0]?.detail).toContain("later steps did not run");
    expect(mismatch?.observations).toHaveLength(1);
    expect(mismatch?.observations[0]?.detail).toContain('Observed target text: "0"');
    expect(mismatch?.observations[0]?.detail).toContain(
      '"action":"expect_text","target":{"by":"id","value":"counterValue"},"contains":"Get started"',
    );
    expect(marker?.observations).toHaveLength(1);
    expect(marker?.observations[0]?.detail).toContain(
      `Unique full visible text: "Get started: ${text}"`,
    );
    expect(marker?.observations[0]?.detail).toContain('"by":"id","value":"empty-state"');
    await expect(
      readFile(path.join(cwd, ".openfactory/hydration-requests.json"), "utf8"),
    ).rejects.toMatchObject({ code: "ENOENT" });
  }, 120_000);

  test("suggests the rendered uppercase label without accepting the source-case target", async () => {
    const { cwd, request } = await disposableHtmlFixture(
      '<main><strong style="text-transform:uppercase">Quiet skies</strong><p data-empty-state>No transmissions.</p></main>',
      [
        scenario("source-case", "wide", {
          action: "expect_text",
          target: { by: "text", value: "Quiet skies" },
          contains: "Quiet skies",
        }),
        scenario("rendered-case", "compact", {
          action: "expect_text",
          target: { by: "text", value: "QUIET SKIES" },
          contains: "QUIET SKIES",
        }),
      ],
    );
    const result = await verify(cwd, request, "rendered-case");
    expect(result.receipt.scenarios[0]?.status).toBe("failed");
    expect(result.receipt.scenarios[0]?.observations[0]?.detail).toContain(
      'Unique full visible text: "QUIET SKIES"',
    );
    expect(result.receipt.scenarios[1]?.status).toBe("passed");
  }, 120_000);

  test("reports wrong value, checked, and enabled assertions from real Chrome", async () => {
    const { cwd, request } = await disposableFixture([
      scenario("wrong-value", "wide", {
        action: "expect_value",
        target: role("textbox", "Item name"),
        equals: "wrong value",
      }),
      scenario("wrong-checked", "compact", {
        action: "expect_checked",
        target: role("checkbox", "Remember item"),
        equals: false,
      }),
      scenario("wrong-enabled", "wide", {
        action: "expect_enabled",
        target: role("button", "Add item"),
        equals: false,
      }),
    ]);

    const result = await verify(cwd, request, "wrong-basic");

    expect(result.receipt.status).toBe("failed");
    expectFailed(result, "wrong-value", "The requested value did not match.");
    expectFailed(result, "wrong-checked", "The requested checked state did not match.");
    expectFailed(result, "wrong-enabled", "The requested enabled state did not match.");
  }, 120_000);

  test("reports mixed, invalid ARIA, and non-control assertions from real Chrome", async () => {
    const { cwd, request } = await disposableFixture([
      scenario("native-indeterminate", "compact", {
        action: "expect_checked",
        target: role("checkbox", "Indeterminate"),
        equals: true,
      }),
      scenario("aria-missing", "wide", {
        action: "expect_checked",
        target: role("checkbox", "ARIA missing"),
        equals: true,
      }),
      scenario("aria-invalid", "compact", {
        action: "expect_checked",
        target: role("checkbox", "ARIA invalid"),
        equals: true,
      }),
      scenario("wrong-control", "wide", {
        action: "expect_enabled",
        target: role("heading", "Not a control"),
        equals: true,
      }),
      scenario("missing-target", "compact", {
        action: "expect_enabled",
        target: role("textbox", "Missing target"),
        equals: true,
      }),
    ]);

    const result = await verify(cwd, request, "wrong-control-shapes");

    expect(result.receipt.status).toBe("failed");
    expectFailed(
      result,
      "native-indeterminate",
      "The requested control has a mixed checked state.",
    );
    expectFailed(result, "aria-missing", "The requested control has no valid checked state.");
    expectFailed(result, "aria-invalid", "The requested control has no valid checked state.");
    expectFailed(result, "wrong-control", "The requested target is not an interactive control.");
    expectFailed(result, "missing-target", "The requested accessible target was not visible.");
  }, 120_000);

  test("reports ambiguity and preserves fieldset and ARIA enabled-state rules", async () => {
    const { cwd, request } = await disposableFixture([
      scenario("ambiguous", "wide", {
        action: "expect_enabled",
        target: role("button", "Ambiguous"),
        equals: true,
      }),
      scenario("fieldset-first-legend", "compact", {
        action: "expect_enabled",
        target: role("button", "Legend action"),
        equals: true,
      }),
      scenario("aria-ancestor-disabled", "wide", {
        action: "expect_enabled",
        target: role("button", "ARIA ancestor disabled"),
        equals: false,
      }),
    ]);

    const result = await verify(cwd, request, "ambiguous-and-disabled");

    expect(result.receipt.status).toBe("failed");
    expectFailed(result, "ambiguous", "The requested accessible target was ambiguous.");
    expectPassed(result, "fieldset-first-legend", "The requested enabled state matched.");
    expectPassed(result, "aria-ancestor-disabled", "The requested enabled state matched.");
  }, 120_000);

  test("accepts correct native, ARIA, value, visibility, and enabled assertions in real Chrome", async () => {
    const { cwd, request } = await disposableFixture([
      scenario("native-checked-true", "compact", {
        action: "expect_checked",
        target: role("checkbox", "Remember item"),
        equals: true,
      }),
      scenario("aria-checked-true", "wide", {
        action: "expect_checked",
        target: role("checkbox", "ARIA true"),
        equals: true,
      }),
      scenario("aria-checked-false", "compact", {
        action: "expect_checked",
        target: role("checkbox", "ARIA false"),
        equals: false,
      }),
      scenario("select-value", "wide", {
        action: "expect_value",
        target: role("combobox", "Choice"),
        equals: "Option B",
      }),
      scenario("heading-visible", "compact", {
        action: "expect_visible",
        target: role("heading", "Page heading"),
      }),
      scenarioWithSteps("text-and-enabled-states", "wide", [
        {
          action: "expect_value",
          target: role("textbox", "Item name"),
          equals: "captured value",
        },
        {
          action: "expect_enabled",
          target: role("button", "Add item"),
          equals: true,
        },
        {
          action: "expect_enabled",
          target: role("button", "Disabled button"),
          equals: false,
        },
      ]),
    ]);

    const result = await verify(cwd, request, "positive-final");

    expect(result.receipt.status).toBe("passed");
    expect(result.receipt.artifactUnchanged).toBe(true);
    expect(result.receipt.findings).toEqual([]);
    expect(result.receipt.scenarios).toHaveLength(6);
    expectPassed(result, "native-checked-true", "The requested checked state matched.");
    expectPassed(result, "aria-checked-true", "The requested checked state matched.");
    expectPassed(result, "aria-checked-false", "The requested checked state matched.");
    expectPassed(result, "select-value", "The requested value matched.");
    expectPassed(result, "heading-visible", "The requested target was visible.");
    expectPassedSteps(result, "text-and-enabled-states", [
      "The requested value matched.",
      "The requested enabled state matched.",
      "The requested enabled state matched.",
    ]);
  }, 120_000);

  test("waits for persisted checked state to hydrate after reload and bounds a missing target", async () => {
    const { cwd, request } = await disposableHtmlFixture(
      `<!doctype html>
<main>
  <h1>Hydrated tasks</h1>
  <div id="tasks"></div>
</main>
<script>
  const storageKey = "factory-host-hydrated-task";
  if (localStorage.getItem(storageKey) === null) localStorage.setItem(storageKey, "checked");
  addEventListener("load", () => {
    setTimeout(() => {
      const label = document.createElement("label");
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.setAttribute("aria-label", "Persisted task");
      checkbox.checked = localStorage.getItem(storageKey) === "checked";
      label.append(checkbox, " Persisted task");
      document.querySelector("#tasks").replaceChildren(label);
    }, 300);
  });
</script>`,
      [
        scenarioWithSteps("hydrated-checked-after-reload", "compact", [
          { action: "reload" },
          {
            action: "expect_visible",
            target: role("checkbox", "Persisted task"),
          },
          {
            action: "expect_checked",
            target: role("checkbox", "Persisted task"),
            equals: true,
          },
        ]),
        scenario("missing-hydrated-target", "wide", {
          action: "expect_visible",
          target: role("checkbox", "Never rendered"),
        }),
      ],
    );

    const startedAt = Date.now();
    const result = await verify(cwd, request, "hydrated-checked-after-reload");

    expect(Date.now() - startedAt).toBeLessThan(30_000);
    expect(result.receipt.status).toBe("failed");
    expect(result.receipt.scenarios).toHaveLength(2);
    expectPassedSteps(result, "hydrated-checked-after-reload", [
      "Reloaded the same-origin app.",
      "The requested target was visible.",
      "The requested checked state matched.",
    ]);
    expectFailed(
      result,
      "missing-hydrated-target",
      "The requested accessible target was not visible.",
    );
  }, 120_000);

  test("waits for asynchronous text and a late target after reload in wide and compact Chrome", async () => {
    const { cwd, request } = await disposableHtmlFixture(
      `<!doctype html>
<main>
  <h1>Saved tasks</h1>
  <p data-testid="saved-status">Loading saved tasks</p>
  <div id="late-status"></div>
</main>
<script>
  addEventListener("load", async () => {
    const data = await fetch("/hydrated-data").then((response) => response.json());
    document.querySelector('[data-testid="saved-status"]').textContent = data.message;
    const late = document.createElement("p");
    late.setAttribute("data-testid", "late-status");
    late.textContent = data.message;
    document.querySelector("#late-status").append(late);
  });
</script>`,
      (["wide", "compact"] as const).flatMap((viewport) => [
        scenarioWithSteps(`stable-hydrated-text-${viewport}`, viewport, [
          { action: "reload" },
          {
            action: "expect_text",
            target: { by: "test_id", value: "saved-status" },
            contains: "Saved task restored",
          },
        ]),
        scenarioWithSteps(`late-hydrated-text-${viewport}`, viewport, [
          { action: "reload" },
          {
            action: "expect_text",
            target: { by: "test_id", value: "late-status" },
            contains: "Saved task restored",
          },
        ]),
      ]),
    );

    const result = await verify(cwd, request, "hydrated-text");

    expect(result.receipt.findings).toEqual([]);
    expect(result.receipt.status).toBe("passed");
    expect(result.receipt.artifactUnchanged).toBe(true);
    expect(result.receipt.findings).toEqual([]);
    expect(result.receipt.scenarios).toHaveLength(4);
    for (const viewport of ["wide", "compact"] as const) {
      for (const prefix of ["stable-hydrated-text", "late-hydrated-text"]) {
        expectPassedSteps(result, `${prefix}-${viewport}`, [
          "Reloaded the same-origin app.",
          "The requested text was visible.",
        ]);
      }
    }
  }, 120_000);

  test("waits for a scroll-revealed control before clicking exactly once at wide and compact sizes", async () => {
    const { cwd, request } = await disposableHtmlFixture(
      `<!doctype html><style>html { scroll-behavior: smooth } #lore { margin-top: 180vh } button { position: fixed; bottom: 20px; right: 20px }</style>
<a href="#lore">Enter the Archive</a><section id="lore"><h2>Lore and highlights</h2></section>
<button hidden>Back to top</button><output id="clicks">0</output>
<script>
let clicks = 0;
const button = document.querySelector('button');
addEventListener('scroll', () => { if (scrollY > innerHeight / 2) button.hidden = false; });
button.onclick = () => { document.querySelector('#clicks').textContent = String(++clicks); scrollTo({top: 0, behavior: 'smooth'}); };
</script>`,
      (["wide", "compact"] as const).map((viewport) =>
        scenarioWithSteps(`scroll-${viewport}`, viewport, [
          { action: "click", target: { by: "role", role: "link", name: "Enter the Archive" } },
          { action: "expect_visible", target: role("heading", "Lore and highlights") },
          { action: "click", target: role("button", "Back to top") },
          { action: "expect_text", target: { by: "id", value: "clicks" }, contains: "1" },
        ]),
      ),
    );
    const result = await verify(cwd, request, "scroll-revealed");
    expect(result.receipt.status).toBe("passed");
    expect(result.receipt.artifactUnchanged).toBe(true);
    expect(result.receipt.scenarios.map(({ status }) => status)).toEqual(["passed", "passed"]);
  }, 120_000);

  test("captures the initial viewport after smooth return navigation and reload", async () => {
    const { cwd, request } = await disposableHtmlFixture(
      `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>html{scroll-behavior:smooth}body{margin:0}header{height:40px;background:#ff00ff}#archive{margin-top:180vh;min-height:80vh}button{position:fixed;bottom:20px;right:20px}</style>
<header></header><h1>Initial page</h1><output id="scroll-state">At top</output><a href="#archive">Open archive</a><section id="archive"><h2>Archive</h2></section><button hidden>Back to top</button>
<script>const button=document.querySelector('button');addEventListener('scroll',()=>{button.hidden=scrollY<=innerHeight/2;document.querySelector('#scroll-state').textContent=scrollY===0?'At top':'Scrolling'});button.onclick=()=>{history.replaceState(null,'',location.pathname);scrollTo({top:0,behavior:'smooth'})};</script>`,
      (["wide", "compact"] as const).map((viewport) =>
        scenarioWithSteps(`settled-${viewport}`, viewport, [
          { action: "click", target: { by: "role", role: "link", name: "Open archive" } },
          { action: "expect_visible", target: role("heading", "Archive") },
          { action: "click", target: role("button", "Back to top") },
          {
            action: "expect_text",
            target: { by: "id", value: "scroll-state" },
            contains: "At top",
          },
          { action: "reload" },
          { action: "expect_visible", target: role("heading", "Initial page") },
        ]),
      ),
    );
    const result = await verify(cwd, request, "settled-capture");
    expect(result.receipt.status).toBe("passed");
    for (const scenario of result.receipt.scenarios) {
      expect(scenario.screenshot).toBeDefined();
      const png = PNG.sync.read(await readFile(scenario.screenshot!.path));
      const offset = (20 * png.width + 20) * 4;
      expect([...png.data.subarray(offset, offset + 4)]).toEqual([255, 0, 255, 255]);
    }
  }, 120_000);

  test("waits for a delayed input and fills once while refusing an ambiguous click immediately", async () => {
    const { cwd, request } = await disposableHtmlFixture(
      `<!doctype html><div id="controls"></div><output id="edits">0</output>
<button onclick="fetch('/hydrated-data')">Duplicate action</button><button id="duplicate" onclick="fetch('/hydrated-data')">Duplicate action</button>
<script>addEventListener('load', () => setTimeout(() => {
  document.querySelector('#duplicate').remove();
  const input = document.createElement('input'); input.id = 'late-input';
  let edits = 0; input.oninput = () => document.querySelector('#edits').textContent = String(++edits);
  document.querySelector('#controls').append(input);
}, 500));</script>`,
      [
        scenarioWithSteps("delayed-fill", "wide", [
          { action: "fill", target: { by: "id", value: "late-input" }, value: "Ready" },
          { action: "expect_value", target: { by: "id", value: "late-input" }, equals: "Ready" },
          { action: "expect_text", target: { by: "id", value: "edits" }, contains: "1" },
        ]),
        scenario("ambiguous-click", "compact", {
          action: "click",
          target: role("button", "Duplicate action"),
        }),
      ],
    );
    const result = await verify(cwd, request, "control-readiness");
    expect(result.receipt.scenarios[0]?.status).toBe("passed");
    expectFailed(result, "ambiguous-click", "The requested accessible target was ambiguous.");
    await expect(
      readFile(path.join(cwd, ".openfactory/hydration-requests.json"), "utf8"),
    ).rejects.toMatchObject({ code: "ENOENT" });
  }, 120_000);

  test("bounds absent targets and refuses ambiguity without replaying mutating operations", async () => {
    const { cwd, request } = await disposableHtmlFixture(
      `<!doctype html>
<main>
  <p data-testid="unchanged-status">No saved task</p>
  <p data-testid="ambiguous-status">Saved task restored</p>
  <p data-testid="ambiguous-status" id="duplicate">Saved task restored</p>
  <div id="late-controls"></div>
</main>
<script>
  addEventListener("load", () => {
    setTimeout(() => {
      document.querySelector("#duplicate").remove();

    }, 350);
  });
</script>`,
      [
        scenario("text-never-present", "wide", {
          action: "expect_text",
          target: { by: "test_id", value: "unchanged-status" },
          contains: "Saved task restored",
        }),
        scenario("text-target-never-present", "compact", {
          action: "expect_text",
          target: { by: "test_id", value: "absent-status" },
          contains: "Saved task restored",
        }),
        scenario("ambiguous-text", "wide", {
          action: "expect_text",
          target: { by: "test_id", value: "ambiguous-status" },
          contains: "Saved task restored",
        }),
        scenario("missing-click-not-retried", "compact", {
          action: "click",
          target: { by: "test_id", value: "late-button" },
        }),
        scenario("missing-fill-not-retried", "wide", {
          action: "fill",
          target: { by: "test_id", value: "late-input" },
          value: "Do not retry writes",
        }),
      ],
    );

    const startedAt = Date.now();
    const result = await verify(cwd, request, "text-failure-guards");

    expect(Date.now() - startedAt).toBeLessThan(30_000);
    expect(result.receipt.status).toBe("failed");
    expect(result.receipt.artifactUnchanged).toBe(true);
    expect(result.receipt.scenarios).toHaveLength(5);
    expectFailed(result, "text-never-present", "The requested text was not present on the target.");
    expectFailed(
      result,
      "text-target-never-present",
      "The requested accessible target was not visible.",
    );
    expectFailed(result, "ambiguous-text", "The requested accessible target was ambiguous.");
    expectFailed(
      result,
      "missing-click-not-retried",
      "The requested accessible target was not visible.",
    );
    expectFailed(
      result,
      "missing-fill-not-retried",
      "The requested accessible target was not visible.",
    );
    expect(
      await validateStampedHostBrowserVerification({
        rawText: JSON.stringify({ verdict: "accept", hostVerificationEvidence: result }),
        factoryId: result.receipt.factoryId,
        stationId: result.receipt.stationId,
        captureDigest: CAPTURE_DIGEST,
      }),
    ).toEqual({
      kind: "invalid",
      findings: [
        "The Checker host evidence does not prove a passed, unchanged product for this Factory, station, and capture.",
      ],
    });
  }, 120_000);

  test.each(["expect_text", "click"] as const)(
    "preserves cancellation while waiting for %s after reload without recording a verdict",
    async (action) => {
      const { cwd, request } = await disposableHtmlFixture(
        `<!doctype html>
<main><p data-testid="saved-status">Loading saved tasks</p><button data-testid="never-ready" hidden>Never ready</button></main>
<script>addEventListener("load", () => fetch("/hydrated-data"));</script>`,
        [
          scenarioWithSteps("cancel-text-poll", "wide", [
            { action: "reload" },
            action === "click"
              ? { action, target: { by: "test_id" as const, value: "never-ready" } }
              : {
                  action,
                  target: { by: "test_id" as const, value: "saved-status" },
                  contains: "Never arrives",
                },
          ]),
          scenario("compact-not-reached", "compact", {
            action: "expect_text",
            target: { by: "test_id", value: "saved-status" },
            contains: "Never arrives",
          }),
        ],
      );
      const controller = new AbortController();
      const rejection = expect(
        verify(cwd, request, "cancel-text-poll", controller.signal),
      ).rejects.toMatchObject({ name: "AbortError" });
      try {
        const deadline = Date.now() + 8_000;
        let requests = 0;
        while (requests < 2 && Date.now() < deadline) {
          requests = await readFile(
            path.join(cwd, ".openfactory", "hydration-requests.json"),
            "utf8",
          ).then(Number, () => 0);
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        expect(requests).toBeGreaterThanOrEqual(2);
        controller.abort();
        await rejection;
        const evidenceRoot = directories.find((directory) =>
          path
            .basename(directory)
            .startsWith("openfactory-host-browser-evidence-cancel-text-poll-"),
        );
        expect(evidenceRoot).toEqual(expect.any(String));
        expect(await readdir(evidenceRoot!, { recursive: true })).toEqual([]);
      } finally {
        controller.abort();
        await rejection;
      }
    },
    120_000,
  );

  test("a heading named Hello is unique when main is labelled by that heading", async () => {
    const { cwd, request } = await disposableHtmlFixture(
      `<!doctype html>
<main aria-labelledby="page-title">
  <p class="eyebrow">Local server check</p>
  <h1 id="page-title">Hello</h1>
  <p>This page confirms the local HTTP server is responding.</p>
  <button type="button">Check health</button>
  <p>Health not checked</p>
</main>`,
      [
        scenario("hello-heading", "wide", {
          action: "expect_visible",
          target: role("heading", "Hello"),
        }),
        scenario("health-button", "compact", {
          action: "click",
          target: role("button", "Check health"),
        }),
      ],
    );

    const result = await verify(cwd, request, "labelled-main-heading");

    expect(result.receipt.status).toBe("passed");
    expectPassed(result, "hello-heading", "The requested target was visible.");
    expectPassed(result, "health-button", "Activated the requested target.");
  }, 120_000);

  test("clicks a radio whose accessible name hides a decorative glyph", async () => {
    const { cwd, request } = await disposableHtmlFixture(
      `<!doctype html>
<main>
  <h1>Aaj ka Panchang</h1>
  <button type="button" role="radio" aria-checked="false">
    <span aria-hidden="true">♈</span>
    <span>Mesha</span>
    <span>Aries</span>
  </button>
  <button type="button" role="radio" aria-checked="false">
    <span aria-hidden="true">♍</span>
    <span>Kanya</span>
    <span>Virgo</span>
  </button>
</main>`,
      [
        scenario("wide-rashi", "wide", {
          action: "click",
          target: role("radio", "Kanya VIRGO"),
        }),
        scenario("compact-rashi", "compact", {
          action: "click",
          target: role("radio", "Kanya VIRGO"),
        }),
      ],
    );

    const result = await verify(cwd, request, "rashi-radio-glyph");

    expect(result.receipt.status).toBe("passed");
    expectPassed(result, "wide-rashi", "Activated the requested target.");
    expectPassed(result, "compact-rashi", "Activated the requested target.");
  }, 120_000);

  test("heading falls back to a labelled landmark only when no heading exists", async () => {
    const { cwd, request } = await disposableHtmlFixture(
      `<!doctype html>
<main aria-label="Hello"><p>Hello from the landmark only.</p></main>`,
      [
        scenario("landmark-heading-wide", "wide", {
          action: "expect_visible",
          target: role("heading", "Hello"),
        }),
        scenario("landmark-heading-compact", "compact", {
          action: "expect_visible",
          target: role("heading", "Hello"),
        }),
      ],
    );

    const result = await verify(cwd, request, "landmark-heading-fallback");

    expect(result.receipt.status).toBe("passed");
    expectPassed(result, "landmark-heading-wide", "The requested target was visible.");
    expectPassed(result, "landmark-heading-compact", "The requested target was visible.");
  }, 120_000);
});

function role(
  roleName: "button" | "textbox" | "combobox" | "checkbox" | "heading" | "radio",
  name: string,
): HostBrowserTargetV1 {
  return { by: "role", role: roleName, name };
}

function scenario(
  id: string,
  viewport: "wide" | "compact",
  ...steps: HostBrowserStepV1[]
): HostBrowserScenarioV1 {
  return {
    id,
    outcomeId: id,
    title: `Verify ${id}`,
    viewport,
    steps,
  };
}

function scenarioWithSteps(
  id: string,
  viewport: "wide" | "compact",
  steps: HostBrowserStepV1[],
): HostBrowserScenarioV1 {
  return {
    id,
    outcomeId: id,
    title: `Verify ${id}`,
    viewport,
    steps,
  };
}

async function disposableFixture(
  scenarios: HostBrowserScenarioV1[],
): Promise<{ cwd: string; request: HostBrowserRequestV1 }> {
  return disposableHtmlFixture(FIXTURE_HTML, scenarios);
}

async function disposableHtmlFixture(
  html: string,
  scenarios: HostBrowserScenarioV1[],
): Promise<{ cwd: string; request: HostBrowserRequestV1 }> {
  const cwd = await mkdtemp(path.join(tmpdir(), "openfactory-host-browser-e2e-"));
  directories.push(cwd);
  await mkdir(path.join(cwd, ".openfactory"), { recursive: true });
  await writeFile(
    path.join(cwd, ".openfactory", "intent-contract.v1.json"),
    JSON.stringify({
      revision: 1,
      originalGoal: "Verify the disposable host-browser fixture.",
      outcomes: scenarios.map(({ id }) => ({
        id,
        statement: `The ${id} host-browser check is recorded.`,
        observableEvidence: `The ${id} scenario produces a bounded browser receipt.`,
      })),
    }),
  );
  await writeFile(
    path.join(cwd, "server.mjs"),
    `import { createServer } from "node:http";
import { writeFileSync } from "node:fs";
const html = ${JSON.stringify(html)};
let hydrationRequests = 0;
createServer((request, response) => {
  if (request.url === "/hydrated-data") {
    writeFileSync(".openfactory/hydration-requests.json", String(++hydrationRequests));
    setTimeout(() => {
      response.writeHead(200, { "content-type": "application/json; charset=utf-8" });
      response.end(JSON.stringify({ message: "Saved task restored" }));
    }, 350);
    return;
  }
  if (request.url === "/health") {
    response.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
    response.end("ok");
    return;
  }
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  response.end(html);
}).listen(Number(process.env.PORT), "127.0.0.1");
`,
  );
  return {
    cwd,
    request: { schemaVersion: 1, kind: "host_browser_request", scenarios },
  };
}

async function verify(
  cwd: string,
  request: HostBrowserRequestV1,
  suffix: string,
  signal: AbortSignal = new AbortController().signal,
): Promise<HostBrowserVerificationResult> {
  const evidenceRoot = await mkdtemp(
    path.join(tmpdir(), `openfactory-host-browser-evidence-${suffix}-`),
  );
  directories.push(evidenceRoot);
  let checks = 0;
  const result = await runHostBrowserVerification(
    {
      factoryId: `factory_host_browser_${suffix}`,
      stationId: "station_checker",
      repoRoot: cwd,
      cwd,
      captureDigest: CAPTURE_DIGEST,
      request,
      requestDigest: hostBrowserRequestDigest(request),
      signal,
      async verifyUnchanged() {
        checks += 1;
        return true;
      },
    },
    { evidenceStore: createFileHostBrowserEvidenceStore({ root: evidenceRoot }) },
  );
  expect(checks).toBe(2);
  expect(result.receiptPath).toContain(evidenceRoot);
  expect(await readFile(result.receiptPath, "utf8")).toContain('"host_browser_receipt"');
  return result;
}

function expectFailed(result: HostBrowserVerificationResult, id: string, detail: string): void {
  expect(result.receipt.scenarios).toContainEqual(
    expect.objectContaining({
      id,
      status: "failed",
      observations: [{ step: 0, passed: false, detail: expect.stringContaining(detail) }],
    }),
  );
}

function expectPassed(result: HostBrowserVerificationResult, id: string, detail: string): void {
  expect(result.receipt.scenarios).toContainEqual(
    expect.objectContaining({
      id,
      status: "passed",
      observations: [{ step: 0, passed: true, detail }],
    }),
  );
}

function expectPassedSteps(
  result: HostBrowserVerificationResult,
  id: string,
  details: string[],
): void {
  expect(result.receipt.scenarios).toContainEqual(
    expect.objectContaining({
      id,
      status: "passed",
      observations: details.map((detail, step) => ({ step, passed: true, detail })),
    }),
  );
}

const FIXTURE_HTML = `<!doctype html>
<main>
  <label>Item name <input aria-label="Item name" value="captured value"></label>
  <label><input type="checkbox" aria-label="Remember item" checked> Remember item</label>
  <select aria-label="Choice"><option>Option A</option><option selected>Option B</option></select>
  <input id="indeterminate" type="checkbox" aria-label="Indeterminate">
  <button aria-label="Add item">Add item</button>
  <button aria-label="Disabled button" disabled>Disabled button</button>
  <div role="checkbox" aria-label="ARIA true" aria-checked="true">ARIA true</div>
  <div role="checkbox" aria-label="ARIA false" aria-checked="false">ARIA false</div>
  <div role="checkbox" aria-label="ARIA missing">Missing state</div>
  <div role="checkbox" aria-label="ARIA invalid" aria-checked="maybe">Invalid state</div>
  <h1 role="heading" aria-label="Not a control">Not a control</h1>
  <h1>Page heading</h1>
  <button aria-label="Ambiguous">First</button>
  <button aria-label="Ambiguous">Second</button>
  <fieldset disabled>
    <legend><button aria-label="Legend action">Legend action</button></legend>
    <button aria-label="Fieldset disabled">Fieldset disabled</button>
  </fieldset>
  <div aria-disabled="true"><button aria-label="ARIA ancestor disabled">ARIA ancestor disabled</button></div>
</main>
<script>document.querySelector("#indeterminate").indeterminate = true;</script>`;
