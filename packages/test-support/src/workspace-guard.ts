import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

// A surface a test leaves to find its own workspace is refused here, never reaching the home's.
const guard = mkdtempSync(join(tmpdir(), "musai-unnamed-workspace-"));
writeFileSync(join(guard, ".musai"), "");
process.env["MUSAI_WORKSPACE"] = guard;

afterAll(() => {
  rmSync(guard, { recursive: true, force: true });
});
