import { staveText, workspaceSourceAliases } from "@musai/test-support/workspace-sources";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [staveText()],
  resolve: { alias: workspaceSourceAliases() },
  test: {
    // Some tests spawn processes, so tests and hooks get a budget sized for that.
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
