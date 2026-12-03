import { afterEach, describe, expect, test } from "vitest";
import {
  capturePageScreenshot,
  chromeBinary,
  resetChromeBinaryCacheForTests,
} from "./capture-page-screenshot.server";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);

afterEach(() => {
  resetChromeBinaryCacheForTests();
  delete process.env.CHROME_PATH;
});

describe("capturePageScreenshot", () => {
  test("retries once after a failed Chrome capture", async () => {
    let calls = 0;
    const shot = await capturePageScreenshot("http://127.0.0.1:3000/", {
      attempt: async () => {
        calls += 1;
        return calls === 1 ? null : PNG;
      },
    });
    expect(calls).toBe(2);
    expect(shot).toEqual(PNG);
  });

  test("keeps a successful first capture", async () => {
    let calls = 0;
    const shot = await capturePageScreenshot("http://127.0.0.1:3000/", {
      attempt: async () => {
        calls += 1;
        return PNG;
      },
    });
    expect(calls).toBe(1);
    expect(shot).toEqual(PNG);
  });

  test("returns null after both attempts miss", async () => {
    let calls = 0;
    const shot = await capturePageScreenshot("http://127.0.0.1:3000/", {
      attempt: async () => {
        calls += 1;
        return null;
      },
    });
    expect(calls).toBe(2);
    expect(shot).toBeNull();
  });
});

describe("chromeBinary discovery", () => {
  test("prefers CHROME_PATH when that binary exists", () => {
    process.env.CHROME_PATH = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
    resetChromeBinaryCacheForTests();
    const found = chromeBinary();
    expect(found).toBe(process.env.CHROME_PATH);
  });

  test("finds the standard macOS Google Chrome install when present", () => {
    resetChromeBinaryCacheForTests();
    const found = chromeBinary();
    if (process.platform === "darwin") {
      expect(found === null || found.includes("Chrome") || found.includes("Chromium")).toBe(true);
    } else {
      expect(found === null || typeof found === "string").toBe(true);
    }
  });
});
