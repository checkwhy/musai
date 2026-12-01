import { staveText, workspaceSourceAliases } from "@musai/test-support/workspace-sources";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [staveText()],
  resolve: { alias: workspaceSourceAliases() },
  test: {
    // A suite reads reports by the kinds' patterns; a model reader is asked only by a live test.
    env: { MUSAI_READER: "regex" },
    // Tests and hooks initialise workspaces through git and install modules, starting processes.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    include: ["test/**/*.test.ts"],
    setupFiles: [
      "@musai/test-support/index-guard",
      "@musai/test-support/workspace-guard",
      "@musai/test-support/observation-guard",
    ],
  },
});
