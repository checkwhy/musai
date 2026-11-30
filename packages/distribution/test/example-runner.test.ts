import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packageRootFrom } from "@musai/store";
import { execa } from "execa";
import { afterEach, describe, expect, test } from "vitest";
import { statesAResult } from "../src/stated.js";

const RUNNER = join(packageRootFrom(import.meta.url), "dist", "bin", "example.js");
const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

/** A package named `tiny` whose `double` doubles, or does whatever `body` says. */
async function tiny(body = "(n) => n * 2"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "musai-example-"));
  dirs.push(dir);
  await writeFile(join(dir, "package.json"), JSON.stringify({ name: "tiny", type: "module", exports: "./index.js" }));
  await writeFile(join(dir, "index.js"), `export const double = ${body};\n`);
  return dir;
}

async function run(dir: string, lang: string, code: string, before: { lang: string; code: string }[] = []) {
  const said = await execa("node", [RUNNER, JSON.stringify({ lang, code, before })], { cwd: dir, reject: false });
  return { exit: said.exitCode, lines: said.stdout.split("\n") };
}

const python = await execa("python3", ["--version"], { reject: false }).then(
  ({ exitCode }) => exitCode === 0,
  () => false,
);

describe("an example that states its result is run as the page shows it", () => {
  test("holds where each stated result is what the code gives", async () => {
    const dir = await tiny();

    const { exit, lines } = await run(dir, "js", "import {double} from 'tiny';\n\ndouble(2);\n//=> 4\n");

    expect(exit).toBe(0);
    expect(lines[0]).toBe("line 3: double(2) gives 4, as the page says");
  });

  test("fails where the code gives otherwise, its last line naming what it gave and what the page says", async () => {
    const dir = await tiny("(n) => n * 3");

    const { exit, lines } = await run(dir, "js", "import {double} from 'tiny';\ndouble(2);\n//=> 4\n");

    expect(exit).toBe(1);
    expect(lines.at(-1)).toBe("line 2: double(2) gives 6, where the page says 4");
  });

  test("reads an import an earlier example on the page made", async () => {
    const dir = await tiny();

    const { exit } = await run(dir, "js", "double(5);\n//=> 10\n", [
      { lang: "js", code: "import {double} from 'tiny';" },
    ]);

    expect(exit).toBe(0);
  });

  test("leaves out an earlier example's import of a name the example declares itself", async () => {
    const dir = await tiny();

    const { exit } = await run(dir, "js", "const double = (n) => n + n;\ndouble(5);\n//=> 10\n", [
      { lang: "js", code: "import double from 'tiny';" },
    ]);

    expect(exit).toBe(0);
  });

  test("a result that changes with the arguments or the clock is no claim the page makes", async () => {
    const dir = await tiny();

    const { exit, lines } = await run(dir, "js", "console.log(process.argv[3]);\n//=> '--flag'\n");

    expect(exit).toBe(2);
    expect(lines[0]).toBe("no result the page states reads as a value");
  });

  test("an example that writes a file or opens the network reads as not run, and writes nothing", async () => {
    const dir = await tiny();

    const wrote = await run(
      dir,
      "js",
      `import fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(join(dir, "made"))}, "x");\n//=> undefined\n`,
    );
    const fetched = await run(dir, "js", "await fetch('https://example.com');\n//=> undefined\n");

    expect(wrote.exit).toBe(2);
    expect(wrote.lines[0]).toContain("could not run here");
    expect(await readdir(dir)).not.toContain("made");
    expect(fetched.exit).toBe(2);
    expect(fetched.lines[0]).toContain("the network is off while musai runs an example unasked");
  });

  test.runIf(python)("a Python session holds or fails line by line, and a write in it reads as not run", async () => {
    const dir = await tiny();
    await writeFile(join(dir, "half.py"), "def half(n):\n    return n / 2\n");

    const held = await run(dir, "pycon", ">>> from half import half\n>>> half(4)\n2.0\n");
    const failed = await run(dir, "pycon", ">>> from half import half\n>>> half(4)\n2\n");
    const wrote = await run(dir, "pycon", `>>> open(${JSON.stringify(join(dir, "made"))}, "w").write("x")\n1\n`);

    expect(held.exit).toBe(0);
    expect(failed.exit).toBe(1);
    expect(failed.lines.at(-1)).toBe("line 2: half(4) gives 2.0, where the page says 2");
    expect(wrote.exit).toBe(2);
    expect(await readdir(dir)).not.toContain("made");
  });
});

describe("which examples state a result", () => {
  test("a JavaScript arrow comment or a Python session does, plain code does not", () => {
    expect(statesAResult("js", "f(1);\n//=> 2")).toBe(true);
    expect(statesAResult("JavaScript", "f(1); // => 2")).toBe(true);
    expect(statesAResult("pycon", ">>> f(1)\n2")).toBe(true);
    expect(statesAResult("python", "f(1)")).toBe(false);
    expect(statesAResult("sh", "echo 1 //=> 1")).toBe(false);
  });
});
