import { expect, test } from "vitest";
import type { HostedAgent } from "./agent-host.shared";
import { PendingDispatchAttempt } from "./pending-dispatch.server";

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function controlledAgent(input: {
  cancel: () => Promise<void>;
  archive: () => Promise<void>;
}): HostedAgent {
  return {
    id: "owned-governor",
    async send() {
      throw new Error("No send is admitted by these cleanup contracts");
    },
    async waitForFinish() {
      throw new Error("No wait is admitted by these cleanup contracts");
    },
    cancel: input.cancel,
    archive: input.archive,
    async refresh() {
      return null;
    },
    current() {
      return null;
    },
  };
}

test("pending cleanup retry replaces a settled failure but never duplicates in-flight exact cleanup", async () => {
  const attempt = new PendingDispatchAttempt(() => true);
  const retryEntered = gate(),
    releaseRetry = gate();
  let cancels = 0,
    archives = 0;
  const agent = controlledAgent({
    async cancel() {
      cancels += 1;
      if (cancels === 1) throw new Error("Transient controlled cancel failure");
      retryEntered.resolve();
      await releaseRetry.promise;
    },
    async archive() {
      archives += 1;
    },
  });
  await attempt.registerGovernor(agent);
  expect(attempt.safe).toBe(false);
  attempt.cancel("archive", Date.now() + 1_000);
  attempt.finish();
  expect(await attempt.drain(Date.now() + 1_000)).toBe(false);
  expect(cancels).toBe(1);
  expect(archives).toBe(1);
  expect(attempt.safe).toBe(false);
  attempt.cancel("archive", Date.now() + 1_000);
  await retryEntered.promise;
  attempt.cancel("archive", Date.now() + 1_000);
  const draining = attempt.drain(Date.now() + 1_000);
  expect(cancels).toBe(2);
  expect(archives).toBe(1);
  expect(attempt.safe).toBe(false);
  releaseRetry.resolve();
  expect(await draining).toBe(true);
  expect(cancels).toBe(2);
  expect(archives).toBe(1);
  expect(attempt.safe).toBe(true);
});

test("a timed-out create remains owned until the actual late handle is cleaned and setup settles", async () => {
  const attempt = new PendingDispatchAttempt(() => true);
  const create = gate(),
    cleanupEntered = gate(),
    releaseCleanup = gate();
  let cancels = 0,
    archives = 0;
  const agent = controlledAgent({
    async cancel() {
      cancels += 1;
      cleanupEntered.resolve();
      await releaseCleanup.promise;
    },
    async archive() {
      archives += 1;
    },
  });
  const operation = (async () => {
    try {
      await create.promise;
      await attempt.registerGovernor(agent);
    } catch (error) {
      expect(attempt.isCancellation(error)).toBe(true);
    } finally {
      attempt.finish();
    }
  })();
  attempt.cancel("archive", Date.now());
  expect(await attempt.drain(Date.now())).toBe(false);
  expect(attempt.safe).toBe(false);
  create.resolve();
  await cleanupEntered.promise;
  expect(await attempt.drain(Date.now())).toBe(false);
  expect(cancels).toBe(1);
  expect(archives).toBe(0);
  releaseCleanup.resolve();
  await operation;
  expect(await attempt.drain(Date.now() + 1_000)).toBe(true);
  expect(cancels).toBe(1);
  expect(archives).toBe(1);
});

test("prepared drain waits for the original resource promise independently of setup completion", async () => {
  const attempt = new PendingDispatchAttempt(() => true);
  const cleanup = gate();
  let stops = 0;
  attempt.registerPrepared({
    stop() {
      stops += 1;
    },
    cleanup: () => cleanup.promise,
    transfer() {},
  });
  attempt.cancel("shutdown", Date.now());
  attempt.finish();
  expect(await attempt.drain(Date.now())).toBe(false);
  expect(attempt.safe).toBe(false);
  expect(stops).toBe(1);
  cleanup.resolve();
  expect(await attempt.drain(Date.now() + 1_000)).toBe(true);
  expect(attempt.safe).toBe(true);
});

test("Stop joins an already-admitted normal failure cancel instead of invoking cancel twice", async () => {
  const attempt = new PendingDispatchAttempt(() => true);
  const entered = gate(),
    release = gate();
  let cancels = 0,
    archives = 0;
  const agent = controlledAgent({
    async cancel() {
      cancels += 1;
      entered.resolve();
      await release.promise;
    },
    async archive() {
      archives += 1;
    },
  });
  await attempt.registerGovernor(agent);
  const normalCancel = attempt.cancelGovernor(agent);
  await entered.promise;
  attempt.cancel("archive", Date.now() + 1_000);
  attempt.finish();
  expect(await attempt.drain(Date.now())).toBe(false);
  expect(cancels).toBe(1);
  expect(archives).toBe(0);
  release.resolve();
  await normalCancel;
  expect(await attempt.drain(Date.now() + 1_000)).toBe(true);
  expect(cancels).toBe(1);
  expect(archives).toBe(1);
});
