import { describe, expect, test } from "vitest";
import { extractJsonObject } from "./structured-result.shared";

describe("reading the JSON a station ended its turn with", () => {
  test("a verdict followed by a closing note, after evidence that contains JSON", () => {
    // The shape of a real Checker turn on Pi MiniMax-M2.7 that was read as a failure.
    const text = [
      '| `GET /version` | `200`, body `{"version":"1.0.1"}` ✅ |',
      '| `GET /health` | `{"ok":true}` ✅ |',
      "",
      '{"verdict":"accept","blocking":[]}',
      "[Thought] All good. npm start works on default port 8000.",
      "Final receipt.",
    ].join("\n");
    expect(JSON.parse(extractJsonObject(text))).toEqual({ verdict: "accept", blocking: [] });
  });

  test("the last verdict wins over one quoted earlier from the instructions", () => {
    const text =
      'The contract says the last message is exactly {"verdict":"reject","blocking":["…"]}.\n\nDone:\n{"verdict":"accept","blocking":[]}';
    expect(JSON.parse(extractJsonObject(text))).toEqual({ verdict: "accept", blocking: [] });
  });

  test("a fenced receipt and a plain object still read as before", () => {
    expect(extractJsonObject('```json\n{"ok":true}\n```')).toBe('{"ok":true}');
    expect(extractJsonObject('{"ok":true}')).toBe('{"ok":true}');
    expect(
      JSON.parse(extractJsonObject('Here it is: {"ok": true, "note": "a } inside"} thanks')),
    ).toEqual({
      ok: true,
      note: "a } inside",
    });
  });
});
