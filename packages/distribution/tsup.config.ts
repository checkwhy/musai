import { defineConfig } from "tsup";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    "bin/cli": "src/bin/cli.ts",
    "bin/mcp": "src/bin/mcp.ts",
    "bin/example": "src/bin/example.ts",
  },
  format: ["esm"],
  dts: false,
  clean: true,
  target: "node24",
});
