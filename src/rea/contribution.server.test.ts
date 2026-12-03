import { beforeEach, expect, test, vi } from "vitest";
import type { PluginContext, PluginHandlerContext } from "@openkals/plugin";
import { contributeReaHandlers } from "./contribution.server";
const fake = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("./service.server", () => ({ createHostReaService: fake.create }));
function fixture() {
  const handlers = new Map<string, (input: never, context: PluginHandlerContext) => unknown>();
  const plugin: Pick<PluginContext, "handle"> = {
    handle(contract, handler) {
      handlers.set(
        contract.name,
        handler as (input: never, context: PluginHandlerContext) => unknown,
      );
    },
  };
  const service = {
    availability: vi.fn(() => ({ state: "unavailable" })),
    verify: vi.fn(async (_input: unknown, _list: (options: unknown) => unknown) => ({ ok: true })),
    start: vi.fn(async (_input: unknown, _list: (options: unknown) => unknown) => ({ ok: true })),
    get: vi.fn(async (_input: unknown, _list: (options: unknown) => unknown) => ({ ok: true })),
    cancel: vi.fn(async (_input: unknown, _list: (options: unknown) => unknown) => ({ ok: true })),
    dispose: vi.fn(async () => ({ cleaned: true })),
  };
  fake.create.mockReturnValue(service);
  const dispose = contributeReaHandlers(plugin);
  const host = Object.freeze({
    serverId: "s",
    home: "/private-state",
    pluginId: "factory",
    installationId: "factory",
    packagedRuntime: null,
  });
  const list = vi.fn(async () => []);
  const context = { host, openkals: { workspaces: { list } } } as unknown as PluginHandlerContext;
  const invoke = (name: string, input: unknown = {}) => {
    const handler = handlers.get(name);
    if (!handler) throw Error("missing_handler");
    return handler(input as never, context);
  };
  return { service, dispose, context, host, list, handlers, invoke };
}
beforeEach(() => vi.clearAllMocks());
test("registers five actual contracts without probing and binds one actual trusted host on first request", async () => {
  const f = fixture();
  expect(f.handlers.size).toBe(5);
  expect(fake.create).not.toHaveBeenCalled();
  await f.invoke("factory.rea.availability");
  expect(fake.create).toHaveBeenCalledTimes(1);
  expect(fake.create).toHaveBeenCalledWith(f.host);
  expect(f.service.verify).not.toHaveBeenCalled();
  for (const [name, method] of [
    ["factory.rea.verify.request", "verify"],
    ["factory.rea.start", "start"],
    ["factory.rea.get", "get"],
    ["factory.rea.cancel", "cancel"],
  ] as const) {
    const input = { workspaceId: "w", cwd: "/owned" };
    await f.invoke(name, input);
    expect(f.service[method]).toHaveBeenCalledWith(input, expect.any(Function));
    const list = f.service[method].mock.calls[0][1] as (options: unknown) => unknown;
    await list({ limit: 1 });
    expect(f.list).toHaveBeenCalledWith({ limit: 1 });
  }
  await f.dispose();
  expect(f.service.dispose).toHaveBeenCalledTimes(1);
});
test("host replacement closes the retained instance without switching and dispose joins its exact first promise", async () => {
  const f = fixture();
  await f.invoke("factory.rea.availability");
  let resolve!: (value: { cleaned: boolean }) => void;
  const original = new Promise<{ cleaned: boolean }>((r) => {
    resolve = r;
  });
  f.service.dispose.mockReturnValue(original);
  const replacement = { ...f.context, host: { ...f.host } };
  await f.handlers.get("factory.rea.get")!({} as never, replacement);
  expect(f.service.dispose).toHaveBeenCalledTimes(1);
  expect(fake.create).toHaveBeenCalledTimes(1);
  const first = f.dispose();
  expect(f.dispose()).toBe(first);
  let settled = false;
  void first.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  await Promise.resolve();
  expect(settled).toBe(false);
  resolve({ cleaned: false });
  await expect(first).rejects.toThrow("rea_cleanup_incomplete");
  expect(f.dispose()).toBe(first);
});
test("shutdown before first RPC remains unavailable and never admits a later host binding", async () => {
  const f = fixture();
  await f.dispose();
  expect(fake.create).toHaveBeenCalledWith();
  await f.invoke("factory.rea.availability");
  expect(fake.create).toHaveBeenCalledTimes(1);
  expect(f.service.dispose).toHaveBeenCalledTimes(1);
});
