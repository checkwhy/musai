import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    {
      name: "stave-text",
      transform(code, id) {
        return id.endsWith(".stave") ? { code: "export default " + JSON.stringify(code) + ";", map: null } : undefined;
      },
    },
  ],
  // The engine is read from its source, so a change to it is tested without a rebuild.
  resolve: { alias: { "@musai/stave": fileURLToPath(new URL("../stave/src/index.ts", import.meta.url)) } },
  test: {
    testTimeout: 60_000,
    include: ["test/**/*.test.ts"],
  },
});
