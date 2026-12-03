import { describe, expect, test } from "vitest";
import { MAINTENANCE_TEMPLATE } from "./catalog.shared";
import { validateFactoryTemplateForHost } from "./validate-host.server";

describe("validateFactoryTemplateForHost", () => {
  test("forwards an explicit zero catalog budget without starting provider discovery", async () => {
    let snapshots = 0;
    const validation = await validateFactoryTemplateForHost({
      template: MAINTENANCE_TEMPLATE,
      providerCatalogTimeoutMs: 0,
      openkals: {
        providers: {
          snapshot: async () => {
            snapshots += 1;
            return { entries: [] };
          },
        },
      },
    });
    expect(snapshots).toBe(0);
    expect(validation.valid).toBe(true);
    expect(validation.runnable).toBe(true);
    expect(validation.issues).toContainEqual(
      expect.objectContaining({ code: "provider_catalog_incomplete", severity: "warning" }),
    );
  });

  test.each([
    {
      mode: "require" as const,
      runnable: false,
      code: "required_binding_unavailable",
      severity: "error",
    },
    {
      mode: "prefer" as const,
      runnable: true,
      code: "preferred_binding_unavailable",
      severity: "warning",
    },
  ])(
    "a bounded host catalog retains $mode policy and ignores contrary client claims",
    async ({ mode, runnable, code, severity }) => {
      const validation = await validateFactoryTemplateForHost({
        template: { ...MAINTENANCE_TEMPLATE, defaultModelChoice: { mode, binding: "claude/opus" } },
        providerCatalogTimeoutMs: 5000,
        clientAvailableProviders: ["claude/opus"],
        openkals: {
          providers: {
            snapshot: async () => ({
              entries: [
                {
                  provider: "codex",
                  status: "ready",
                  enabled: true,
                  models: [{ id: "actual-model" }],
                },
                { provider: "claude", status: "unavailable", enabled: true },
              ],
            }),
          },
        },
      });
      expect(validation.runnable).toBe(runnable);
      expect(validation.issues).toContainEqual(expect.objectContaining({ code, severity }));
    },
  );
  test("uses the host catalog instead of a partial client provider list", async () => {
    const template = {
      ...MAINTENANCE_TEMPLATE,
      defaultModelChoice: {
        mode: "require" as const,
        binding: "claude/opus" as const,
      },
    };
    const validation = await validateFactoryTemplateForHost({
      template,
      clientAvailableProviders: ["claude/opus"],
      supportedProviderIds: ["codex", "claude"],
      openkals: {
        providers: {
          snapshot: async () => ({
            entries: [
              {
                provider: "codex",
                status: "ready",
                enabled: true,
                models: [{ id: "gpt-5.4" }],
              },
              { provider: "claude", status: "unavailable", enabled: true },
            ],
          }),
        },
      },
    });

    expect(validation.runnable).toBe(false);
    expect(validation.issues).toContainEqual(
      expect.objectContaining({
        severity: "error",
        code: "required_binding_unavailable",
      }),
    );
  });

  test("does not trust client availability while server discovery is incomplete", async () => {
    const validation = await validateFactoryTemplateForHost({
      template: {
        ...MAINTENANCE_TEMPLATE,
        defaultModelChoice: {
          mode: "require" as const,
          binding: "claude/opus" as const,
        },
      },
      clientAvailableProviders: ["claude/opus"],
      openkals: { providers: { snapshot: async () => ({ unexpected: true }) } },
    });

    expect(validation.issues).toContainEqual(
      expect.objectContaining({
        severity: "warning",
        code: "provider_catalog_incomplete",
      }),
    );
    expect(validation.issues).not.toContainEqual(
      expect.objectContaining({ code: "required_binding_unavailable" }),
    );
  });

  test("preserves client-supplied compatibility when no host context exists", async () => {
    const validation = await validateFactoryTemplateForHost({
      template: {
        ...MAINTENANCE_TEMPLATE,
        defaultModelChoice: {
          mode: "require" as const,
          binding: "claude/opus" as const,
        },
      },
      clientAvailableProviders: ["codex/gpt-5.4"],
    });

    expect(validation.issues).toContainEqual(
      expect.objectContaining({ code: "required_binding_unavailable" }),
    );
  });
});
