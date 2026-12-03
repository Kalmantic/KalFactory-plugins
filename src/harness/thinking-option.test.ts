import { describe, expect, test } from "vitest";
import {
  ULTRACODE_THINKING_OPTION_ID,
  stationWantsProductThinking,
  thinkingOptionForBinding,
} from "./thinking-option.shared";

const opusWithUltra = [
  {
    id: "claude-sonnet-4-6",
    thinkingOptions: [{ id: "high" }],
  },
  {
    id: "claude-opus-5",
    aliases: ["opus"],
    isDefault: true,
    thinkingOptions: [{ id: "high" }, { id: "xhigh" }, { id: ULTRACODE_THINKING_OPTION_ID }],
  },
];

describe("Claude Ultra Code thinking", () => {
  test("architecture and product writers want product thinking", () => {
    expect(stationWantsProductThinking("architecture")).toBe(true);
    expect(stationWantsProductThinking("implementation")).toBe(true);
    expect(stationWantsProductThinking("integration")).toBe(true);
    expect(stationWantsProductThinking("checking")).toBe(false);
    expect(stationWantsProductThinking("governor")).toBe(false);
    expect(stationWantsProductThinking("documentation")).toBe(false);
  });

  test("uses Ultra Code when the live Claude catalog offers it for that model", () => {
    expect(
      thinkingOptionForBinding({
        binding: "claude/opus",
        role: "implementation",
        models: opusWithUltra,
      }),
    ).toBe(ULTRACODE_THINKING_OPTION_ID);
    expect(
      thinkingOptionForBinding({
        binding: "claude/opus",
        role: "architecture",
        models: opusWithUltra,
      }),
    ).toBe(ULTRACODE_THINKING_OPTION_ID);
  });

  test("leaves thinking unset when the catalog has no Ultra Code option", () => {
    expect(
      thinkingOptionForBinding({
        binding: "claude/opus",
        role: "implementation",
        models: [
          {
            id: "claude-opus-4-6",
            aliases: ["opus"],
            thinkingOptions: [{ id: "high" }, { id: "max" }],
          },
        ],
      }),
    ).toBeUndefined();
  });

  test("does not send Ultra Code on Codex or on checker seats", () => {
    expect(
      thinkingOptionForBinding({
        binding: "codex/gpt-5.4",
        role: "implementation",
        models: opusWithUltra,
      }),
    ).toBeUndefined();
    expect(
      thinkingOptionForBinding({
        binding: "claude/opus",
        role: "checking",
        models: opusWithUltra,
      }),
    ).toBeUndefined();
  });

  test("uses an explicit advertised effort across providers and roles", () => {
    expect(
      thinkingOptionForBinding({
        binding: "claude/opus",
        role: "checking",
        models: opusWithUltra,
        effort: "high",
      }),
    ).toBe("high");
    expect(
      thinkingOptionForBinding({
        binding: "codex/gpt-5.4",
        role: "implementation",
        models: [{ id: "gpt-5.4", thinkingOptions: [{ id: "medium" }, { id: "high" }] }],
        effort: "medium",
      }),
    ).toBe("medium");
  });

  test("never sends an explicit effort that the selected model does not advertise", () => {
    expect(
      thinkingOptionForBinding({
        binding: "claude/opus",
        role: "implementation",
        models: opusWithUltra,
        effort: "medium",
      }),
    ).toBeUndefined();
  });
});

describe("the machine thinking default", () => {
  const models = [
    {
      id: "glm-5.3-flash",
      thinkingOptions: [{ id: "low" }, { id: "medium" }, { id: "high" }, { id: "xhigh" }],
    },
  ];
  test("applies when the run did not pick its own effort", () => {
    expect(thinkingOptionForBinding({ binding: "pi/glm-5.3-flash", models, machine: "high" })).toBe(
      "high",
    );
    expect(
      thinkingOptionForBinding({ binding: "pi/glm-5.3-flash", models, machine: "medium" }),
    ).toBe("medium");
    // Max is the provider's highest level it offers.
    expect(thinkingOptionForBinding({ binding: "pi/glm-5.3-flash", models, machine: "max" })).toBe(
      "xhigh",
    );
  });
  test("gives way to the run's own effort", () => {
    expect(
      thinkingOptionForBinding({
        binding: "pi/glm-5.3-flash",
        models,
        machine: "high",
        effort: "low",
      }),
    ).toBe("low");
  });
});
