import { access, readFile } from "node:fs/promises";
import path from "node:path";

export async function inferStartCommand(
  cwd: string,
): Promise<{ command: string; args: string[]; readyPath: string } | null> {
  const pkg = await readPackage(cwd);
  if (pkg && packageHasDependencies(pkg)) {
    return { command: "npm", args: ["start"], readyPath: "/health" };
  }
  if (await exists(path.join(cwd, "server.mjs"))) {
    return { command: process.execPath, args: ["server.mjs"], readyPath: "/health" };
  }
  if (await exists(path.join(cwd, "server.py"))) {
    return { command: "python3", args: ["server.py"], readyPath: "/health" };
  }
  if (await exists(path.join(cwd, "app.py"))) {
    return { command: "python3", args: ["app.py"], readyPath: "/health" };
  }
  if (pkg) {
    return { command: "npm", args: ["start"], readyPath: "/health" };
  }
  return null;
}

async function readPackage(cwd: string): Promise<Record<string, unknown> | null> {
  try {
    return JSON.parse(await readFile(path.join(cwd, "package.json"), "utf8")) as Record<
      string,
      unknown
    >;
  } catch {
    return null;
  }
}

function packageHasDependencies(pkg: Record<string, unknown>): boolean {
  const names = [
    ...Object.keys(record(pkg.dependencies)),
    ...Object.keys(record(pkg.optionalDependencies)),
  ];
  return names.length > 0;
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  return value as Record<string, unknown>;
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}
