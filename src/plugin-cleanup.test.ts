import { afterEach, expect, test, vi } from "vitest";
import contribute from "../index";

const shutdownFactoryRuntime = vi.hoisted(() => vi.fn<() => Promise<void>>());

vi.mock("./factory-handlers.server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./factory-handlers.server")>()),
  shutdownFactoryRuntime,
}));

vi.mock("./factory-ui.client", () => ({
  FactoryAgentLauncher: () => null,
  FactoryLauncher: () => null,
  FactoryPrLauncher: () => null,
  FactoryPrWorkspacePanel: () => null,
  FactoryWorkspacePanel: () => null,
}));

vi.mock("./intake/panel.client", () => ({ FactoryIntakePanel: () => null }));
vi.mock("./factory-attention.client", () => ({ FactoryAttention: () => null }));
vi.mock("./factory-impact.client", () => ({ FactoryImpact: () => null }));
vi.mock("./rea/panel.client", () => ({ FactoryReaPanel: () => null }));
vi.mock("./squad-preview/panel.client", () => ({ SquadPreviewPanel: () => null }));

afterEach(() => {
  vi.useRealTimers();
  shutdownFactoryRuntime.mockReset();
});

test("plugin cleanup waits for the Factory checkpoint beyond two seconds", async () => {
  vi.useFakeTimers();
  let finishShutdown: () => void = () => undefined;
  shutdownFactoryRuntime.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finishShutdown = resolve;
      }),
  );
  const plugin = new Proxy(
    {},
    {
      get: () => () => undefined,
      has: (_target, key) => key === "handle",
    },
  ) as Parameters<typeof contribute>[0];
  const cleanup = contribute(plugin);
  let completed = false;
  const stopping = Promise.resolve(cleanup()).then(() => {
    completed = true;
  });

  await vi.advanceTimersByTimeAsync(2_001);
  expect(completed).toBe(false);
  finishShutdown();
  await stopping;
  expect(completed).toBe(true);
  expect(shutdownFactoryRuntime).toHaveBeenCalledOnce();
});
