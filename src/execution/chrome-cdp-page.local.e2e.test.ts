import { createServer, type RequestListener, type Server } from "node:http";
import { afterEach, describe, expect, test } from "vitest";
import { installedChromeBinary, withChromePage } from "./chrome-cdp-page.server";

const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
});

describe.skipIf(!installedChromeBinary())("Chrome CDP page disposable local boundary", () => {
  test("uses real Chrome against loopback and blocks an off-origin subresource", async () => {
    const origin = await localFixture();
    const chrome = installedChromeBinary();
    if (!chrome) throw new Error("Chrome disappeared after test discovery");

    const result = await withChromePage(chrome, 390, 844, async (page) => {
      await page.restrictToOrigin(origin);
      await page.navigate(origin);
      await expect(page.navigate("https://example.invalid/escape")).rejects.toThrow(
        "approved loopback origin",
      );
      const text = await page.call<string>(
        "function () { return document.querySelector('main')?.textContent || ''; }",
      );
      const capture = await page.capture();
      return { text, capture, violations: await page.policyViolations() };
    });

    expect(result.text).toContain("Disposable real fixture");
    expect(result.capture).toMatchObject({ width: 390, height: 844 });
    expect(result.capture.png.length).toBeGreaterThan(1_024);
    expect(result.violations).toContainEqual(expect.stringContaining("https://example.invalid"));
  });

  test("navigate and reload wait for delayed module listeners before form submission", async () => {
    const origin = await delayedModuleFixture();
    const chrome = installedChromeBinary();
    if (!chrome) throw new Error("Chrome disappeared after test discovery");

    const submitted = await withChromePage(chrome, 390, 844, async (page) => {
      await page.navigate(origin);
      const submit = `function () {
        const input = document.querySelector('#host');
        const form = document.querySelector('form');
        if (!(input instanceof HTMLInputElement) || !(form instanceof HTMLFormElement)) {
          throw new Error('Fixture form is missing');
        }
        input.value = 'http://127.0.0.1:54415';
        form.requestSubmit();
        return document.querySelector('#result')?.textContent || '';
      }`;
      const initial = await page.call<string>(submit);
      await page.reload();
      return [initial, await page.call<string>(submit)];
    });

    expect(submitted).toEqual(["http://127.0.0.1:54415", "http://127.0.0.1:54415"]);
  });

  test("assertions stay in the top frame when an iframe has its own default context", async () => {
    const origin = await serve((_request, response) => {
      response.setHeader("content-type", "text/html");
      response.end(
        '<!doctype html><main>Top document</main><iframe srcdoc="<main>Child document</main>"></iframe>',
      );
    });
    const chrome = installedChromeBinary();
    if (!chrome) throw new Error("Chrome disappeared after test discovery");
    const text = await withChromePage(chrome, 390, 844, async (page) => {
      await page.restrictToOrigin(origin);
      await page.navigate(origin);
      return page.call<string>(
        "function () { return document.querySelector('main').textContent; }",
      );
    });
    expect(text).toBe("Top document");
  });

  test("navigation and reload allow a same-origin redirect", async () => {
    const origin = await serve((request, response) => {
      if (request.url === "/") {
        response.writeHead(302, { location: "/app" });
        response.end();
        return;
      }
      response.setHeader("content-type", "text/html");
      response.end("<!doctype html><main>Redirected app</main>");
    });
    const chrome = installedChromeBinary();
    if (!chrome) throw new Error("Chrome disappeared after test discovery");
    const result = await withChromePage(chrome, 390, 844, async (page) => {
      await page.restrictToOrigin(origin);
      await page.navigate(origin);
      await page.reload();
      return page.call<string>(
        "function () { return location.pathname + ':' + document.querySelector('main').textContent; }",
      );
    });
    expect(result).toBe("/app:Redirected app");
  });

  test("off-origin redirects remain blocked before reaching their destination", async () => {
    let destinationRequests = 0;
    const destination = await serve((_request, response) => {
      destinationRequests += 1;
      response.end("Should not load");
    });
    const origin = await serve((_request, response) => {
      response.writeHead(302, { location: destination });
      response.end();
    });
    const chrome = installedChromeBinary();
    if (!chrome) throw new Error("Chrome disappeared after test discovery");
    const violations = await withChromePage(chrome, 390, 844, async (page) => {
      await page.restrictToOrigin(origin);
      await expect(page.navigate(origin)).rejects.toThrow();
      return page.policyViolations();
    });
    expect(destinationRequests).toBe(0);
    expect(violations).toContainEqual(expect.stringContaining(destination));
  }, 15_000);

  test("abort interrupts readiness while an external module is still pending", async () => {
    let requested = () => {};
    const moduleRequested = new Promise<void>((resolve) => {
      requested = resolve;
    });
    const origin = await serve((request, response) => {
      if (request.url === "/pending.mjs") {
        requested();
        return;
      }
      response.setHeader("content-type", "text/html");
      response.end(
        '<!doctype html><main>Pending</main><script type="module" src="/pending.mjs"></script>',
      );
    });
    const chrome = installedChromeBinary();
    if (!chrome) throw new Error("Chrome disappeared after test discovery");
    const controller = new AbortController();
    await withChromePage(
      chrome,
      390,
      844,
      async (page) => {
        const outcome = page.navigate(origin).then(
          () => "completed",
          (error: unknown) => (error instanceof Error ? error.name : "unknown"),
        );
        await moduleRequested;
        controller.abort();
        let timeout: ReturnType<typeof setTimeout> | undefined;
        const deadline = new Promise<string>((resolve) => {
          timeout = setTimeout(() => resolve("readiness did not abort"), 1_000);
        });
        try {
          expect(await Promise.race([outcome, deadline])).toBe("AbortError");
        } finally {
          clearTimeout(timeout);
        }
      },
      controller.signal,
    );
  });
});

async function serve(listener: RequestListener): Promise<string> {
  const server = createServer(listener);
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected local fixture port");
  return `http://127.0.0.1:${address.port}`;
}

async function localFixture(): Promise<string> {
  const server = createServer((_request, response) => {
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.end(
      '<!doctype html><main>Disposable real fixture</main><img src="https://example.invalid/blocked.png">',
    );
  });
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected local fixture port");
  return `http://127.0.0.1:${address.port}`;
}

async function delayedModuleFixture(): Promise<string> {
  const server = createServer((request, response) => {
    if (request.url === "/app.mjs") {
      setTimeout(() => {
        response.setHeader("content-type", "text/javascript; charset=utf-8");
        response.end(`
          document.querySelector('form')?.addEventListener('submit', (event) => {
            event.preventDefault();
            const input = document.querySelector('#host');
            const result = document.querySelector('#result');
            if (input instanceof HTMLInputElement && result) result.textContent = input.value;
          });
        `);
      }, 120);
      return;
    }
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.end(
      `<!doctype html><form><input id="host"><button>Connect</button></form><output id="result"></output><script type="module" src="/app.mjs"></script>`,
    );
  });
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected local fixture port");
  return `http://127.0.0.1:${address.port}`;
}
