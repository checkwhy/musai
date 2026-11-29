import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { Steps, stepDirectory, stepKey, testimonyDigest } from "../src/steps.js";

describe("a step kept under its key", () => {
  test("is keyed by its command, its input, what it reads, and by a try only where one is asked for", () => {
    const one = { command: ["m"], input: "b" };
    expect(stepKey(one)).toBe(stepKey({ ...one, attempt: 0, reads: {} }));
    expect(stepKey(one)).not.toBe(stepKey({ ...one, command: ["n"] }));
    expect(stepKey(one)).not.toBe(stepKey({ ...one, input: "c" }));
    expect(stepKey(one)).not.toBe(stepKey({ ...one, attempt: 1 }));
    expect(stepKey({ ...one, reads: { a: "1", b: "2" } })).toBe(stepKey({ ...one, reads: { b: "2", a: "1" } }));
    expect(stepKey(one)).not.toBe(stepKey({ ...one, env: { MODE: "search" } }));
    expect(stepKey({ ...one, reads: { a: "1" } })).not.toBe(stepKey({ ...one, reads: { a: "2" } }));
  });

  test("runs no more steps at once than its width, and performs each step once", async () => {
    const dir = await mkdtemp(join(tmpdir(), "musai-steps-"));
    let running = 0;
    let most = 0;
    let calls = 0;
    const steps = new Steps(
      stepDirectory(dir),
      async (step) => {
        calls += 1;
        running += 1;
        most = Math.max(most, running);
        await new Promise((done) => setTimeout(done, 20));
        running -= 1;
        return { exit: 0, output: "read " + step.input };
      },
      2,
    );
    for (const input of ["a", "b", "c", "d", "a"]) {
      steps.ahead({ command: ["m"], input });
    }
    expect((await steps.run({ command: ["m"], input: "d" })).output).toBe("read d");
    await steps.settled();
    expect([most, calls, steps.made.length]).toEqual([2, 4, 4]);
    const again = new Steps(stepDirectory(dir), async () => ({ exit: 1, output: "a second call" }), 2);
    expect(await again.run({ command: ["m"], input: "a" })).toEqual({ exit: 0, output: "read a" });
    expect((await again.run({ command: ["m"], input: "a" }, true)).output).toBe("read a");
    expect(
      (
        await new Steps(stepDirectory(dir), async () => ({ exit: 1, output: "x" }), 1).run(
          { command: ["m"], input: "a" },
          true,
        )
      ).output,
    ).toBe("x");
    await rm(dir, { recursive: true, force: true });
  });

  test("rebuilds nothing after a step whose testimony came back the same", async () => {
    const dir = await mkdtemp(join(tmpdir(), "musai-steps-"));
    const performed: string[] = [];
    const perform = async (step: { readonly command: readonly string[]; readonly input: string }) => {
      performed.push(step.command[0] + " " + step.input);
      return { exit: 0, output: step.command[0] === "read" ? step.input.toLowerCase() : "summed " + step.input };
    };
    const build = async (source: string) => {
      const steps = new Steps(stepDirectory(dir), perform, 1);
      const read = await steps.run({ command: ["read"], input: source });
      return steps.run({ command: ["sum"], input: "", reads: { read: testimonyDigest(read) } });
    };
    await build("Ann");
    await build("ANN");
    expect(performed).toEqual(["read Ann", "sum ", "read ANN"]);
    await rm(dir, { recursive: true, force: true });
  });
});
