import { once } from "node:events";
import { WebSocketServer } from "ws";
import { expect, test, vi } from "vitest";
import { ChromeCdpPage } from "./chrome-cdp-page.server";

test.each([
  {
    title: "an expired allowed request after reload",
    url: "http://127.0.0.1:51234/slow",
    error: "Invalid InterceptionId.",
    expected: [],
  },
  {
    title: "another allowed-request transport failure",
    url: "http://127.0.0.1:51234/slow",
    error: "Unexpected transport failure",
    expected: ["Browser policy enforcement failed: Unexpected transport failure"],
  },
  {
    title: "an expired off-origin request",
    url: "http://127.0.0.1:51235/blocked",
    error: "Invalid InterceptionId.",
    expected: [
      "Blocked off-origin browser request: http://127.0.0.1:51235/blocked",
      "Browser policy enforcement failed: Invalid InterceptionId.",
    ],
  },
])("policy evidence for $title", async ({ url, error, expected }) => {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Missing fixture port");
  const commands: string[] = [];
  server.on("connection", (socket) => {
    socket.on("message", (data) => {
      const request = JSON.parse(String(data)) as { id: number; method: string };
      commands.push(request.method);
      const response =
        request.method.startsWith("Fetch.") && request.method !== "Fetch.enable"
          ? { id: request.id, error: { message: error } }
          : {
              id: request.id,
              result:
                request.method === "Page.getFrameTree"
                  ? { frameTree: { frame: { id: "top" } } }
                  : {},
            };
      socket.send(JSON.stringify(response));
      if (request.method === "Fetch.enable")
        socket.send(
          JSON.stringify({
            method: "Fetch.requestPaused",
            params: { requestId: "expired-request", request: { url } },
          }),
        );
    });
  });
  let page: ChromeCdpPage | undefined;
  try {
    page = await ChromeCdpPage.connect(`ws://127.0.0.1:${address.port}`, 390, 844);
    await page.restrictToOrigin("http://127.0.0.1:51234");
    const method = url.includes(":51234/") ? "Fetch.continueRequest" : "Fetch.failRequest";
    await vi.waitFor(() => expect(commands).toContain(method));
    expect(await page.policyViolations()).toEqual(expected);
    expect(commands).not.toContain("Fetch.disable");
  } finally {
    page?.close();
    for (const socket of server.clients) socket.terminate();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
