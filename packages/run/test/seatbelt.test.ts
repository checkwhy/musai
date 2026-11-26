import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { deniedReadsIn, enforceReads, seatbeltHere, seatbeltProfile } from "../src/seatbelt.js";

const TOP = "/private/tmp/tree";

describe("a run held to its named reads by sandbox-exec", () => {
  test("its profile denies file data under the folder save each read and the listings holding one", () => {
    expect(
      seatbeltProfile(TOP, [
        { path: `${TOP}/src/lib/a.ts`, directory: false },
        { path: `${TOP}/fixtures`, directory: true },
      ]),
    ).toBe(
      [
        "(version 1)",
        "(allow default)",
        `(deny file-read-data (subpath "${TOP}"))`,
        `(allow file-read-data (literal "${TOP}") (literal "${TOP}/src") (literal "${TOP}/src/lib") (literal "${TOP}/src/lib/a.ts") (subpath "${TOP}/fixtures"))`,
      ].join("\n"),
    );
  });

  test("a path holding a quote or a backslash stays one string in the profile", () => {
    expect(seatbeltProfile('/t/a"b\\c', [])).toContain('(subpath "/t/a\\"b\\\\c")');
  });

  test("a denial is named relative to the folder, once, and one outside it or of another kind is not", () => {
    const log = [
      'Filtering the log data using "eventMessage CONTAINS \\"file-read-data\\""',
      `2026-11-18 20:00:00.000 E  kernel[0:1] (Sandbox) Sandbox: cat(13621) deny(1) file-read-data ${TOP}/b c.txt`,
      `2026-11-18 20:00:00.001 E  kernel[0:1] (Sandbox) Sandbox: node(13622) deny(1) file-read-data ${TOP}/a.txt`,
      `2026-11-18 20:00:00.002 E  kernel[0:1] (Sandbox) Sandbox: cat(13621) deny(1) file-read-data ${TOP}/b c.txt`,
      `2026-11-18 20:00:00.003 E  kernel[0:1] (Sandbox) Sandbox: cat(13623) deny(1) file-read-data ${TOP}-other/x`,
      `2026-11-18 20:00:00.004 E  kernel[0:1] (Sandbox) Sandbox: cat(13624) deny(1) file-write-data ${TOP}/w`,
    ].join("\n");
    expect(deniedReadsIn(log, TOP)).toStrictEqual(["a.txt", "b c.txt"]);
  });

  test.runIf(process.platform === "darwin")(
    "a read outside the named ones is denied and named, and the named one is read",
    async () => {
      expect(await seatbeltHere()).toBe(true);
      const top = await realpath(await mkdtemp(join(tmpdir(), "musai-seatbelt-")));
      try {
        await mkdir(join(top, "named"));
        await writeFile(join(top, "named", "a.txt"), "a\n");
        await writeFile(join(top, "b.txt"), "b\n");
        const enforced = await enforceReads(
          { command: ["/bin/cat", "named/a.txt", "b.txt"], workingDirectory: ".", environment: {}, declared: [] },
          { top, allowed: [{ path: "named", directory: true }] },
        );
        expect(enforced).toStrictEqual({ denied: ["b.txt"], exitCode: 1 });
      } finally {
        await rm(top, { recursive: true, force: true });
      }
    },
    30_000,
  );
});
