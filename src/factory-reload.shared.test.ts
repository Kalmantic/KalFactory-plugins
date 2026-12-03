import { describe, expect, it } from "vitest";
import { factoryReloadBlockers } from "./factory-reload.shared";

describe("factoryReloadBlockers", () => {
  it("keeps in-progress Factories and drops delivered ones", () => {
    const blockers = factoryReloadBlockers([
      { factoryId: "fac_run", name: "Cart", status: "running", workspaceId: "ws-1" },
      {
        factoryId: "fac_done",
        name: "Done",
        status: "delivered_single_path",
        workspaceId: "ws-2",
      },
      { factoryId: "fac_wait", name: "Login", status: "waiting_for_provider", workspaceId: null },
    ]);
    expect(blockers.map((blocker) => blocker.name)).toEqual(["Cart", "Login"]);
  });
});
