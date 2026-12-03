import { describe, expect, test } from "vitest";
import { canStartApp, runAppAction, shouldAutoStartApp } from "./factory-run-ui.shared";

describe("runAppAction", () => {
  test("opens the browser when a preview is already up", () => {
    expect(
      runAppAction({
        ready: true,
        previewUrl: "http://127.0.0.1:50425/",
        startCommand: ["npm", "start"],
      }).label,
    ).toBe("Open in browser");
  });

  test("names a simple local start", () => {
    const action = runAppAction({
      ready: true,
      previewUrl: null,
      startCommand: ["npm", "start"],
    });
    expect(action.label).toBe("Start this app");
    expect(action.hint).toContain("npm start");
  });

  test("starts from an inferred command before a crash-free prove", () => {
    const action = runAppAction({
      ready: false,
      previewUrl: null,
      startCommand: ["node", "server.mjs"],
    });
    expect(
      canStartApp({ ready: false, previewUrl: null, startCommand: ["node", "server.mjs"] }),
    ).toBe(true);
    expect(action.label).toBe("Start this app");
    expect(action.hint).toContain("node server.mjs");
  });

  test("does not start when nothing can be launched", () => {
    expect(canStartApp({ ready: false, previewUrl: null, startCommand: [] })).toBe(false);
    expect(runAppAction({ ready: false, previewUrl: null, startCommand: [] }).hint).toContain(
      "Unlocks",
    );
  });

  test("names a complex local start without hiding the command", () => {
    const action = runAppAction({
      ready: true,
      previewUrl: null,
      startCommand: ["docker", "compose", "up"],
    });
    expect(action.label).toBe("Start locally");
    expect(action.hint).toContain("docker compose up");
    expect(action.hint).toContain("more than one local page");
  });
});

describe("shouldAutoStartApp", () => {
  test("auto-starts a simple local web app once it is proven", () => {
    expect(
      shouldAutoStartApp({
        ready: true,
        previewUrl: null,
        startCommand: ["npm", "start"],
      }),
    ).toBe(true);
  });

  test("auto-starts python3 the same way as node", () => {
    expect(
      shouldAutoStartApp({
        ready: true,
        previewUrl: null,
        startCommand: ["python3", "server.py"],
      }),
    ).toBe(true);
  });

  test("does not auto-start an inferred command that has not been proven", () => {
    expect(
      shouldAutoStartApp({
        ready: false,
        previewUrl: null,
        startCommand: ["node", "server.mjs"],
      }),
    ).toBe(false);
  });

  test("does not auto-start docker or an app that is already open", () => {
    expect(
      shouldAutoStartApp({
        ready: true,
        previewUrl: null,
        startCommand: ["docker", "compose", "up"],
      }),
    ).toBe(false);
    expect(
      shouldAutoStartApp({
        ready: true,
        previewUrl: "http://127.0.0.1:3000/",
        startCommand: ["npm", "start"],
      }),
    ).toBe(false);
  });

  test("does not recreate a preview the user explicitly stopped", () => {
    expect(
      shouldAutoStartApp({
        ready: true,
        previewUrl: null,
        previewAutoStartSuppressed: true,
        startCommand: ["npm", "start"],
      }),
    ).toBe(false);
  });
});
