import { describe, expect, test, vi } from "vitest";
import { downloadBase64File } from "./factory-diagnostics-download.shared";

describe("downloadBase64File", () => {
  test("creates an anchor download for the given file name", () => {
    const click = vi.fn();
    const remove = vi.fn();
    const appendChild = vi.fn();
    const createElement = vi.fn(() => ({
      href: "",
      download: "",
      rel: "",
      style: { display: "" },
      click,
      remove,
    }));
    const createObjectURL = vi.fn(() => "blob:diagnostics");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("document", {
      createElement,
      body: { appendChild },
    });
    vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });
    vi.stubGlobal(
      "Blob",
      class {
        constructor(
          public parts: unknown[],
          public options?: { type?: string },
        ) {}
      },
    );
    vi.stubGlobal("atob", (value: string) => Buffer.from(value, "base64").toString("binary"));

    const ok = downloadBase64File({
      fileName: "open-Factory-diagnostics.zip",
      base64: Buffer.from("PK\u0003\u0004").toString("base64"),
    });

    expect(ok).toBe(true);
    expect(createElement).toHaveBeenCalledWith("a");
    expect(click).toHaveBeenCalledTimes(1);
    expect(appendChild).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:diagnostics");
    const anchor = createElement.mock.results[0]?.value as { download: string };
    expect(anchor.download).toBe("open-Factory-diagnostics.zip");
  });

  test("returns false when DOM download is unavailable", () => {
    vi.stubGlobal("document", undefined);
    expect(
      downloadBase64File({
        fileName: "x.zip",
        base64: "YQ==",
      }),
    ).toBe(false);
  });
});
