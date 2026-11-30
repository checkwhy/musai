import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hexOfRecordId, rawId } from "@musai/records";
import { afterEach, describe, expect, test } from "vitest";
import { programDigest } from "../src/program-digest.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function scratch(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "musai-program-digest-"));
  dirs.push(dir);
  return dir;
}

describe("programDigest", () => {
  test("a compiled program is digested by its own bytes alone", async () => {
    const dir = await scratch();
    const bytes = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 1, 2, 3]);
    await writeFile(join(dir, "tool"), bytes);

    expect(await programDigest(join(dir, "tool"))).toBe(hexOfRecordId(rawId(bytes)));
  });

  test("a launcher reads changed when a module its entry imports is rebuilt", async () => {
    const dir = await scratch();
    await mkdir(join(dir, "dist", "bin"), { recursive: true });
    await writeFile(join(dir, "dist", "bin", "cli.js"), '#!/usr/bin/env node\nimport "../chunk.js";\n');
    await writeFile(join(dir, "dist", "chunk.js"), 'export const hint = "says why";\n');
    await writeFile(join(dir, "musai"), `#!/bin/sh\nexec node "${join(dir, "dist", "bin", "cli.js")}" "$@"\n`);
    const before = await programDigest(join(dir, "musai"));

    await writeFile(join(dir, "dist", "chunk.js"), 'export const hint = "explains";\n');

    expect(await programDigest(join(dir, "musai"))).not.toBe(before);
  });

  test("an entry module reads changed when a package it imports by name is rebuilt", async () => {
    const dir = await scratch();
    await mkdir(join(dir, "node_modules", "dep"), { recursive: true });
    await writeFile(join(dir, "node_modules", "dep", "package.json"), '{"name":"dep","main":"index.js"}\n');
    await writeFile(join(dir, "node_modules", "dep", "index.js"), "module.exports = 1;\n");
    await writeFile(join(dir, "cli.mjs"), 'import dep from "dep";\nimport { readFile } from "node:fs";\n');
    const before = await programDigest(join(dir, "cli.mjs"));

    await writeFile(join(dir, "node_modules", "dep", "index.js"), "module.exports = 2;\n");

    expect(await programDigest(join(dir, "cli.mjs"))).not.toBe(before);
  });

  test("a script naming no file it runs is digested by its own bytes, and an import cycle ends", async () => {
    const dir = await scratch();
    const script = "#!/bin/sh\necho hello\n";
    await writeFile(join(dir, "hello"), script);
    await writeFile(join(dir, "a.mjs"), 'import "./b.mjs";\n');
    await writeFile(join(dir, "b.mjs"), 'import "./a.mjs";\n');

    expect(await programDigest(join(dir, "hello"))).toBe(hexOfRecordId(rawId(Buffer.from(script))));
    expect(await programDigest(join(dir, "a.mjs"))).toMatch(/^[0-9a-f]{64}$/);
  });
});
