import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      {
        find: /^@openkals\/plugin\/server$/,
        replacement: path.join(root, "src/test-fixtures/openkals-plugin.server.ts"),
      },
      {
        find: /^@openkals\/plugin$/,
        replacement: path.join(root, "src/test-fixtures/openkals-plugin.client.ts"),
      },
      {
        find: "react-native",
        replacement: path.join(root, "src/test-fixtures/react-native.web.ts"),
      },
    ],
  },
  test: {
    include: [
      "src/rea/form-model.client.test.ts",
      "src/rea/panel.client.test.tsx",
      "src/squad-preview/panel.client.test.tsx",
      "src/factory-start-attachment-handoff.client.test.ts",
      "src/factory-panes-permission.client.test.ts",
      "src/factory-preview-stop.client.test.ts",
      "src/intake/panel.client.test.ts",
      "src/intake/proposal.client.test.tsx",
      "src/factory-aida.client.test.tsx",
    ],
  },
});
