import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { defineConfig } from "vitest/config";
import { resolveOpenkalsHostCheckout } from "./src/openkals-checkout-path";

const root = dirname(fileURLToPath(import.meta.url));
const openkalsRoot = resolveOpenkalsHostCheckout(root);
const pluginSrc = resolve(openkalsRoot, "packages/plugin/src");

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@openkals\/plugin\/server$/, replacement: resolve(pluginSrc, "server.ts") },
      { find: /^@openkals\/plugin$/, replacement: resolve(pluginSrc, "index.ts") },
      {
        find: /^@openkals\/client$/,
        replacement: resolve(openkalsRoot, "packages/client/src/index.ts"),
      },
      { find: /^zod$/, replacement: resolve(openkalsRoot, "node_modules/zod") },
    ],
  },
  test: {
    include: ["src/**/*.local.e2e.test.ts"],
  },
});
