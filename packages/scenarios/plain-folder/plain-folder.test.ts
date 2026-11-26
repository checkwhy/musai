import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runScenario } from "@musai/test-support";
import { execa } from "execa";
import { expect, test } from "vitest";

interface Checked {
  readonly label: string;
  readonly claim: string;
}

test("a plain folder: checked with nothing written into it and its secrets left out, stale on an edit its tree covers, refused a script while it holds a token, and run as a plain script with no musai", async () => {
  const run = await runScenario(dirname(fileURLToPath(import.meta.url)));
  const parsed = <T>(id: string): T => JSON.parse(run.raw.get(id)!) as T;

  expect(parsed<Checked>("check").label).toBe("holds");
  expect(parsed<{ readonly leftOut: unknown }>("check").leftOut).toEqual([
    { path: ".aws/credentials", why: "secret-shaped" },
    { path: ".env", why: "secret-shaped" },
    { path: "Secrets.JSON", why: "secret-shaped" },
  ]);
  const refusal = run.printed.get("script-token")!.stderr;
  expect(refusal).toContain("deploy.txt, which holds what looks like a JSON web token");
  expect(refusal).not.toContain("eyJ");
  expect(parsed<{ readonly markdown: string }>("render-ignored").markdown).toContain("[x] ✓ the greeting says hello");
  expect(parsed<{ readonly markdown: string }>("render-moved").markdown).toContain("(stale)");
  expect(parsed<Checked>("check-restored").claim).toBe(parsed<Checked>("check").claim);
  expect(parsed<Checked>("mcp-check").label).toBe("holds");
  const plain = parsed<{ readonly script: string; readonly files: readonly string[] }>("plain-script");
  expect(plain.files).toEqual(["check.js", "greeting.json"]);
  const stranger = await mkdtemp(join(tmpdir(), "musai-plain-script-"));
  try {
    await writeFile(join(stranger, "check.sh"), plain.script);
    const ran = await execa("sh", ["check.sh"], { cwd: stranger, reject: false });
    expect(ran.exitCode).toBe(0);
    expect(ran.stderr).toContain("it holds");
  } finally {
    await rm(stranger, { recursive: true, force: true });
  }
});
