import { expect, test } from "vitest";
import type { PluginHandlerContext } from "@openkals/plugin/server";
import { handleFactoryTemplateValidate } from "./factory-handlers.server";
import { MAINTENANCE_TEMPLATE } from "./templates/catalog.shared";

test("interactive validation gives provider readiness a budget below the enclosing RPC deadline", async () => {
  const readinessTimeouts: number[] = [];
  // This handler only borrows provider discovery. The adapter deliberately has
  // no agent, workspace, filesystem, or lifecycle capability.
  const context = {
    openkals: {
      providers: {
        snapshot: async () => ({
          entries: [{ provider: "codex", status: "loading", enabled: true }],
        }),
        waitForReady: async (options: { timeoutMs: number }) => {
          readinessTimeouts.push(options.timeoutMs);
          throw new Error("Controlled readiness timeout");
        },
      },
    },
  } as unknown as PluginHandlerContext;
  const result = await handleFactoryTemplateValidate({ template: MAINTENANCE_TEMPLATE }, context);
  expect(readinessTimeouts).toHaveLength(1);
  expect(readinessTimeouts[0]).toBeGreaterThan(0);
  expect(readinessTimeouts[0]).toBeLessThanOrEqual(5000);
  expect(result).toMatchObject({
    ok: true,
    code: null,
    message: null,
    validation: { valid: true, runnable: true },
  });
  expect(result.validation.issues).toContainEqual(
    expect.objectContaining({ code: "provider_catalog_incomplete", severity: "warning" }),
  );
});
