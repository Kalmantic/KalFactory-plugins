import { expect, test, vi } from "vitest";
import contribute from "../index";

vi.mock("./factory-attention.client", () => ({ FactoryAttention: () => null }));
vi.mock("./factory-impact.client", () => ({ FactoryImpact: () => null }));

vi.mock("./factory-ui.client", () => ({
  FactoryAgentLauncher: () => null,
  FactoryLauncher: () => null,
  FactoryPrLauncher: () => null,
  FactoryPrWorkspacePanel: () => null,
  FactoryWorkspacePanel: () => null,
}));

vi.mock("./intake/panel.client", () => ({ FactoryIntakePanel: () => null }));
vi.mock("./rea/panel.client", () => ({ FactoryReaPanel: () => null }));
vi.mock("./squad-preview/panel.client", () => ({ SquadPreviewPanel: () => null }));

// The host opens its start chat in the Factory or PR run mode, so the plugin
// contributes no create forms: no sidebar create items and no launch surfaces.
test("sidebar create items stay with the host's start chat", () => {
  const sidebarItems: unknown[] = [];
  const surfaces: string[] = [];
  const plugin = new Proxy(
    {},
    {
      get: (_target, key) => {
        if (key === "addSidebarItem") return (item: unknown) => sidebarItems.push(item);
        if (key === "addSurface") return (id: string) => surfaces.push(id);
        return () => undefined;
      },
      has: () => false,
    },
  ) as Parameters<typeof contribute>[0];

  contribute(plugin);

  expect(sidebarItems).toEqual([]);
  expect(surfaces).toEqual(["attention", "impact"]);
});
