import { expect, test } from "vitest";
import type { PluginHandlerContext } from "@openkals/plugin/server";
import {
  isFactoryObserver,
  withFactoryRequestAccessHandler,
} from "./factory-request-access.server";

test("registered handlers retain separate observer authority across concurrent asynchronous calls", async () => {
  // This handler only reads caller authority; a host call would be a test failure.
  const context = (canSteer?: boolean): PluginHandlerContext => ({
    get openkals(): never {
      throw new Error("Authority-only handler must not call the host API");
    },
    ...(canSteer === undefined
      ? {}
      : {
          caller: {
            sessionId: canSteer ? "owner" : "viewer",
            clientId: "context",
            identity: null,
            isOwner: canSteer,
            canSteer,
          },
        }),
  });
  let release: () => void = () => undefined;
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  const handler = withFactoryRequestAccessHandler(async (input: string, received) => {
    await ready;
    return { input, observer: isFactoryObserver(), sessionId: received.caller?.sessionId ?? null };
  });
  try {
    const viewer = handler("read", context(false));
    const owner = handler("steer", context(true));
    const internal = handler("internal", context());
    expect(isFactoryObserver()).toBe(false);
    release();
    expect(await Promise.all([viewer, owner, internal])).toEqual([
      { input: "read", observer: true, sessionId: "viewer" },
      { input: "steer", observer: false, sessionId: "owner" },
      { input: "internal", observer: false, sessionId: null },
    ]);
    expect(isFactoryObserver()).toBe(false);
  } finally {
    release();
  }
});
