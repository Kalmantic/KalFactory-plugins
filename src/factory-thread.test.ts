import { describe, expect, it } from "vitest";
import { goalFromThread } from "./factory-thread.shared";

describe("goalFromThread", () => {
  it("is empty until the user types", () => {
    expect(goalFromThread([], "")).toBe("");
    expect(goalFromThread([{ who: "thread", text: "Enough to convert." }], "  ")).toBe("");
  });

  it("uses what the user entered, including an unsent draft", () => {
    expect(goalFromThread([{ who: "you", text: "Build HealthApp" }], "with a login screen")).toBe(
      "Build HealthApp\n\nwith a login screen",
    );
  });
});
