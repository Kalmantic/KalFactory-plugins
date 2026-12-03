import { execFile, execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const PATH_CHROME_NAMES = [
  "google-chrome",
  "google-chrome-stable",
  "chromium",
  "chromium-browser",
  "chrome",
] as const;

const MACOS_APP_BINARY_NAMES = [
  "Google Chrome",
  "Google Chrome for Testing",
  "Chromium",
  "Brave Browser",
  "Microsoft Edge",
] as const;

const MAC_BUNDLE_QUERIES = [
  'kMDItemCFBundleIdentifier == "com.google.Chrome"',
  'kMDItemCFBundleIdentifier == "com.google.Chrome.for.testing"',
  'kMDItemCFBundleIdentifier == "org.chromium.Chromium"',
  'kMDItemCFBundleIdentifier == "com.brave.Browser"',
  'kMDItemCFBundleIdentifier == "com.microsoft.edgemac"',
] as const;

let cachedChromeBinary: string | null | undefined;

export function isPngBuffer(bytes: Buffer | null | undefined): boolean {
  return Boolean(bytes && bytes.length >= 8 && bytes.subarray(0, 8).equals(PNG_SIGNATURE));
}

/** Test helper — discovery caches the first hit for the process. */
export function resetChromeBinaryCacheForTests(): void {
  cachedChromeBinary = undefined;
}

export function chromeBinary(): string | null {
  if (cachedChromeBinary !== undefined) return cachedChromeBinary;
  cachedChromeBinary = resolveChromeBinary();
  return cachedChromeBinary;
}

function resolveChromeBinary(): string | null {
  for (const candidate of chromeCandidatePaths()) {
    const bin = candidate?.trim();
    if (bin && existsSync(bin)) return bin;
  }
  return null;
}

function chromeCandidatePaths(): string[] {
  const home = homedir();
  const staticCandidates = [
    process.env.CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    path.join(home, "Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
    path.join(
      home,
      "Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
    ),
    path.join(home, "Applications/Chromium.app/Contents/MacOS/Chromium"),
    "/opt/homebrew/bin/google-chrome",
    "/opt/homebrew/bin/chromium",
    "/usr/local/bin/google-chrome",
    "/usr/local/bin/chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ];
  return uniquePaths([
    ...staticCandidates,
    ...pathChromeCandidates(),
    ...macSpotlightChromeCandidates(),
  ]);
}

function pathChromeCandidates(): string[] {
  const pathEnv = process.env.PATH ?? "";
  const out: string[] = [];
  for (const dir of pathEnv.split(path.delimiter)) {
    const trimmed = dir.trim();
    if (!trimmed) continue;
    for (const name of PATH_CHROME_NAMES) {
      out.push(path.join(trimmed, name));
    }
  }
  return out;
}

function macSpotlightChromeCandidates(): string[] {
  if (process.platform !== "darwin") return [];
  const apps: string[] = [];
  for (const query of MAC_BUNDLE_QUERIES) {
    try {
      const stdout = execFileSync("mdfind", [query], {
        encoding: "utf8",
        timeout: 3_000,
        stdio: ["ignore", "pipe", "ignore"],
      });
      for (const line of stdout.split("\n")) {
        const app = line.trim();
        if (app.endsWith(".app")) apps.push(app);
      }
    } catch {
      // Spotlight can be unavailable in sandboxes; static candidates still apply.
    }
  }
  return apps.flatMap((app) => {
    const binary = macosAppBinary(app);
    return binary ? [binary] : [];
  });
}

function macosAppBinary(appPath: string): string | null {
  const macOs = path.join(appPath, "Contents", "MacOS");
  if (!existsSync(macOs)) return null;
  for (const preferred of MACOS_APP_BINARY_NAMES) {
    const full = path.join(macOs, preferred);
    if (existsSync(full)) return full;
  }
  try {
    const entries = readdirSync(macOs).filter((name) => !name.startsWith("."));
    if (entries.length === 1) return path.join(macOs, entries[0]!);
  } catch {
    return null;
  }
  return null;
}

function uniquePaths(candidates: Array<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const candidate of candidates) {
    const bin = candidate?.trim();
    if (!bin || seen.has(bin)) continue;
    seen.add(bin);
    out.push(bin);
  }
  return out;
}

export async function capturePageScreenshot(
  url: string,
  options?: { attempt?: (target: string) => Promise<Buffer | null> },
): Promise<Buffer | null> {
  const attempt = options?.attempt ?? captureChromeScreenshot;
  const first = await attempt(url);
  if (first) {
    return first;
  }
  return attempt(url);
}

async function captureChromeScreenshot(url: string): Promise<Buffer | null> {
  const chrome = chromeBinary();
  if (!chrome) {
    return null;
  }
  const dir = await mkdtemp(path.join(tmpdir(), "factory-shot-"));
  const out = path.join(dir, "primary.png");
  const profile = path.join(dir, "profile");
  try {
    await execFileAsync(
      chrome,
      [
        "--headless=new",
        "--disable-gpu",
        "--hide-scrollbars",
        "--no-first-run",
        "--no-default-browser-check",
        `--user-data-dir=${profile}`,
        "--window-size=1280,800",
        `--screenshot=${out}`,
        url,
      ],
      { timeout: 15_000 },
    );
    const bytes = await readFile(out);
    return isPngBuffer(bytes) ? bytes : null;
  } catch {
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
