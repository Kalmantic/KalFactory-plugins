import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { resolveOpenkalsHostCheckout } from "../openkals-checkout-path";
const hostRoot = resolveOpenkalsHostCheckout(fileURLToPath(new URL("../../", import.meta.url)));
const { JSDOM } = createRequire(path.join(hostRoot, "package.json"))("jsdom");
import { describe, expect, test } from "vitest";
import { HOST_BROWSER_TARGET_OPERATION } from "./host-browser-verification.server";

type Target =
  | { by: "role"; role: "status"; name?: string }
  | { by: "id" | "test_id" | "text"; value: string };

function evaluate(html: string, expected: string, target: Target = { by: "role", role: "status" }) {
  const dom = new JSDOM(`<!doctype html><body>${html}</body>`, { runScripts: "outside-only" });
  try {
    // JSDOM has no layout. Only geometry is supplied; production visibility, role,
    // naming and text matching execute unchanged in the real DOM realm.
    dom.window.HTMLElement.prototype.getBoundingClientRect = () => ({
      x: 0,
      y: 0,
      width: 200,
      height: 30,
      top: 0,
      left: 0,
      right: 200,
      bottom: 30,
      toJSON: () => ({}),
    });
    const operation = dom.window.eval(`(${HOST_BROWSER_TARGET_OPERATION})`) as (
      target: Target,
      operation: "expect_text",
      expected: string,
    ) => { ok: boolean; detail: string };
    return operation(target, "expect_text", expected);
  } finally {
    dom.window.close();
  }
}
const output =
  '<output aria-label="Calculation result" aria-live="polite" style="opacity:1">{"result":2}</output>';

describe("host browser actual DOM target operation", () => {
  test("finds an ordinary HTML counter by its explicit id without treating it as a test id", () => {
    const html = '<div id="counter" style="opacity:1">0</div>';
    expect(evaluate(html, "0", { by: "id", value: "counter" })).toMatchObject({ ok: true });
    expect(evaluate(html, "0", { by: "test_id", value: "counter" })).toMatchObject({ ok: false });
    expect(evaluate(html, "1", { by: "id", value: "counter" })).toMatchObject({ ok: false });
  });

  test("literal id targets reject hidden, missing, duplicate and selector-like values", () => {
    const div = '<div id="counter" style="opacity:1">0</div>';
    const target = { by: "id", value: "counter" } as const;
    expect(evaluate(div.replace("opacity:1", "opacity:1;display:none"), "0", target)).toMatchObject(
      { ok: false },
    );
    expect(evaluate(div, "0", { by: "id", value: "other" })).toMatchObject({ ok: false });
    expect(evaluate(div + div, "0", target)).toMatchObject({
      ok: false,
      detail: "The requested accessible target was ambiguous.",
    });
    expect(evaluate(div, "0", { by: "id", value: "#counter" })).toMatchObject({ ok: false });
  });
  test("visible text uses an exact normalized innermost match and rejects ambiguity", () => {
    const html = '<div style="opacity:1"><p style="opacity:1">Click  the button</p></div>';
    const target = { by: "text", value: "Click the button" } as const;
    expect(evaluate(html, "Click the button", target)).toMatchObject({ ok: true });
    expect(evaluate(html, "wrong content", target)).toMatchObject({ ok: false });
    expect(evaluate(html, "Click", { by: "text", value: "Click" })).toMatchObject({ ok: false });
    expect(evaluate(html + html, "Click the button", target)).toMatchObject({
      ok: false,
      detail: "The requested accessible target was ambiguous.",
    });
    expect(
      evaluate(
        '<p style="opacity:1;display:none">Click the button</p>',
        "Click the button",
        target,
      ),
    ).toMatchObject({ ok: false });
    expect(
      evaluate('<script style="opacity:1">Click the button</script>', "Click the button", target),
    ).toMatchObject({ ok: false });
  });
  test("case-only suggestions remain failures and never resolve ambiguous targets", () => {
    const html = '<strong style="opacity:1">QUIET SKIES</strong>';
    expect(evaluate(html, "Quiet skies", { by: "text", value: "Quiet skies" })).toMatchObject({
      ok: false,
      suggestedText: "QUIET SKIES",
    });
    expect(
      evaluate(html + html, "Quiet skies", { by: "text", value: "Quiet skies" }),
    ).not.toHaveProperty("suggestedText");
    expect(evaluate(html, "QUIET SKIES", { by: "text", value: "QUIET SKIES" })).toMatchObject({
      ok: true,
    });
  });
  test("a missing exact text target suggests a unique visible full label without accepting or acting on the partial target", () => {
    const text =
      "Click the button above to increment the counter. The count updates instantly on your device.";
    const full = `Get started: ${text}`;
    const html = `<main style="opacity:1"><div style="opacity:1"><strong style="opacity:1">Get started:</strong> ${text}</div></main>`;
    expect(evaluate(html, text, { by: "text", value: text })).toMatchObject({
      ok: false,
      detail: "The requested accessible target was not visible.",
      suggestedText: full,
    });
    expect(evaluate(html + html, text, { by: "text", value: text })).not.toHaveProperty(
      "suggestedText",
    );
    expect(
      evaluate(html.replaceAll("opacity:1", "opacity:1;display:none"), text, {
        by: "text",
        value: text,
      }),
    ).not.toHaveProperty("suggestedText");
  });
  test.each(["id", "test_id"] as const)(
    "an invented %s matching a unique visible semantic marker gets a text hint without an alias",
    (by) => {
      const html =
        '<div class="empty-state" data-empty-state style="opacity:1"><strong style="opacity:1">Get started:</strong> Click Add one.</div>';
      const target = { by, value: "empty-state" };
      expect(evaluate(html, "Get started", target)).toMatchObject({
        ok: false,
        detail: "The requested accessible target was not visible.",
        suggestedText: "Get started: Click Add one.",
      });
      expect(evaluate(html + html, "Get started", target)).not.toHaveProperty("suggestedText");
      expect(
        evaluate(html.replaceAll("opacity:1", "opacity:1;display:none"), "Get started", target),
      ).not.toHaveProperty("suggestedText");
    },
  );
  test("a text mismatch records the actual target text so an unrun click cannot be blamed", () => {
    expect(
      evaluate('<div id="counterValue" style="opacity:1">0</div>', "Get started", {
        by: "id",
        value: "counterValue",
      }),
    ).toMatchObject({ ok: false, observedText: "0" });
  });
  test("finds native output by its implicit status role and verifies actual result text", () => {
    expect(evaluate(output, '{"result":2}')).toMatchObject({ ok: true });
    expect(evaluate(output, '{"result":3}')).toMatchObject({ ok: false });
  });
  test("keeps hidden and missing targets refused", () => {
    expect(
      evaluate(output.replace("opacity:1", "opacity:1;display:none"), '{"result":2}'),
    ).toMatchObject({ ok: false });
    expect(evaluate('<div style="opacity:1">{"result":2}</div>', '{"result":2}')).toMatchObject({
      ok: false,
    });
  });
  test("explicit roles retain priority and explicit status remains compatible", () => {
    expect(
      evaluate(output.replace("<output ", '<output role="button" '), '{"result":2}'),
    ).toMatchObject({ ok: false });
    expect(
      evaluate(output.replace("<output ", '<output role="status" '), '{"result":2}'),
    ).toMatchObject({ ok: true });
  });
  test("a named status finds the region by its id, else the page's only status region", () => {
    const greeting =
      '<p id="greeting" role="status" style="opacity:1"><span>Hello</span><span>, Ada</span>!</p>';
    const named = { by: "role", role: "status", name: "Greeting" } as const;
    expect(evaluate(greeting, "Hello, Ada", named)).toMatchObject({ ok: true });
    expect(evaluate(greeting.replace('id="greeting" ', ""), "Hello, Ada", named)).toMatchObject({
      ok: true,
    });
    const two = `${greeting.replace('id="greeting" ', "")}<p role="status" style="opacity:1">Saved</p>`;
    expect(evaluate(two, "Hello, Ada", named)).toMatchObject({
      ok: false,
      detail: "The requested accessible target was not visible.",
    });
  });
});
