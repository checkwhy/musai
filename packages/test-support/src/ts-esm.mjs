import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { workspaceSource } from "./workspace-sources.mjs";

// A relative ".js" specifier with no ".js" file behind it falls back to the sibling ".ts".
registerHooks({
  // A vocabulary's `.stave` text loads as its default export, as the build inlines it.
  load(url, context, nextLoad) {
    if (!url.endsWith(".stave")) {
      return nextLoad(url, context);
    }
    const text = readFileSync(fileURLToPath(url), "utf8");
    return { format: "module", source: `export default ${JSON.stringify(text)};`, shortCircuit: true };
  },
  resolve(specifier, context, nextResolve) {
    const source = workspaceSource(specifier);
    if (source) {
      return nextResolve(source, context);
    }
    if (!specifier.endsWith(".js")) {
      return nextResolve(specifier, context);
    }
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ERR_MODULE_NOT_FOUND") {
        return nextResolve(`${specifier.slice(0, -3)}.ts`, context);
      }
      throw error;
    }
  },
});
