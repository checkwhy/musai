import { staveText, workspaceSourceAliases } from "@musai/test-support/workspace-sources";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [staveText()],
  resolve: { alias: workspaceSourceAliases() },
  test: {
    // A suite reads reports by the kinds' patterns; a model reader is asked only by a live test.
    env: { MUSAI_READER: "regex" },
    include: ["**/*.test.ts"],
    setupFiles: [
      "@musai/test-support/index-guard",
      "@musai/test-support/workspace-guard",
      "@musai/test-support/observation-guard",
    ],
    exclude: ["**/node_modules/**", "**/modules/**"],
    tags: [{ name: "live", description: "asks a real model or API, with MUSAI_LIVE=1 and a key set" }],
    testTimeout: 180_000,
    hookTimeout: 180_000,
  },
});
