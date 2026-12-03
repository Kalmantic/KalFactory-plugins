import { createServer, Server } from "node:net";
import { expect, test } from "vitest";
import { freePort } from "./free-port.server";

class ListenFailureServer extends Server {
  constructor(private readonly failure: Error) {
    super();
  }

  override listen(): this {
    queueMicrotask(() => this.emit("error", this.failure));
    return this;
  }
}

class CloseFailureServer extends Server {
  closedPort = 0;
  nativeCloseCompleted = false;

  constructor(private readonly failure: Error) {
    super();
  }

  override close(callback?: (error?: Error) => void): this {
    const address = this.address();
    if (!address || typeof address === "string") throw new Error("expected a TCP address");
    this.closedPort = address.port;
    return super.close((error) => {
      this.nativeCloseCompleted = true;
      callback?.(error ?? this.failure);
    });
  }
}

test("rejects the exact asynchronous listen error without an unhandled server error", async () => {
  const failure = Object.assign(new Error("listen EPERM: operation not permitted"), {
    code: "EPERM",
  });
  const server = new ListenFailureServer(failure);

  await expect(freePort(() => server)).rejects.toBe(failure);
  expect(server.listening).toBe(false);
});

async function rebindAndClose(port: number): Promise<void> {
  const server = createServer();
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("expected a TCP address");
    expect(address.address).toBe("127.0.0.1");
    expect(address.port).toBe(port);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
    });
  }
}

test("returns an available native loopback port after releasing its listener", async () => {
  const port = await freePort();

  expect(Number.isInteger(port)).toBe(true);
  expect(port).toBeGreaterThan(0);
  expect(port).toBeLessThan(65536);
  expect(port).not.toBe(6767);
  await rebindAndClose(port);
});

test("rejects the exact close callback error after releasing the real listener", async () => {
  const failure = new Error("close callback failed");
  const server = new CloseFailureServer(failure);

  await expect(freePort(() => server)).rejects.toBe(failure);
  expect(server.nativeCloseCompleted).toBe(true);
  expect(server.listening).toBe(false);
  expect(server.closedPort).toBeGreaterThan(0);
  expect(server.closedPort).not.toBe(6767);
  await rebindAndClose(server.closedPort);
});
