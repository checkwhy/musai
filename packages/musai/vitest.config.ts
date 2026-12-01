import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // A suite reads reports by the kinds' patterns; a model reader is asked only by a live test.
    env: { MUSAI_READER: "regex" },
    testTimeout: 300_000,
    setupFiles: [
      "@musai/test-support/index-guard",
      "@musai/test-support/workspace-guard",
      "@musai/test-support/observation-guard",
    ],
  },
});
