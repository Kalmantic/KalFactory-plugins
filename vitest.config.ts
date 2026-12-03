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
      // Factory Medic lives in the host; the heal simulation runs the real one against the plugin.
      {
        find: /^@openkals\/medic\/(.*)$/,
        replacement: resolve(openkalsRoot, "packages/cli/src/medic/$1.ts"),
      },
      { find: /^zod$/, replacement: resolve(openkalsRoot, "node_modules/zod") },
    ],
  },
  test: {
    setupFiles: [resolve(root, "src/test-fixtures/isolated-openkals-home.ts")],
    include: ["src/**/*.test.ts"],
    exclude: [
      "src/**/*.local.e2e.test.ts",
      "src/**/*.real.e2e.test.ts",
      "src/factory-panes-permission.client.test.ts",
      "src/intake/panel.client.test.ts",
      "src/factory-preview-stop.client.test.ts",
      "src/factory-host-check.client.test.ts",
    ],
  },
});
