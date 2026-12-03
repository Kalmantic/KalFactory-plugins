import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const fixtureDirectory = path.dirname(fileURLToPath(import.meta.url));

spawn(process.execPath, [path.join(fixtureDirectory, "server.mjs")], {
  env: process.env,
  stdio: "ignore",
});

// A package manager remains alive while its start script is running. Ignoring
// SIGTERM makes the fixture exercise the bounded force-stop path as well.
process.on("SIGTERM", () => {});
setInterval(() => {}, 1_000);
