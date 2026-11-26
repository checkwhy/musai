import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runScenario, type ScenarioRun, straceRuns } from "@musai/test-support";
import { beforeAll, describe, expect, test } from "vitest";

const SCENARIO_DIR = dirname(fileURLToPath(import.meta.url));

interface Labelled {
  readonly label: string;
}

interface Status extends Labelled {
  readonly decidedBy: { readonly id: string };
}

interface Rendered {
  readonly claims: readonly { readonly statement: string; readonly label: string; readonly reason: string | null }[];
}

interface Narrowing {
  readonly state: string;
  readonly adoption: string;
  readonly dropped?: readonly string[];
}

interface Why extends Labelled {
  readonly runs: readonly { readonly id: string }[];
  readonly narrowing?: Narrowing;
}

interface Adopted {
  readonly adoption: string;
  readonly minted: readonly { readonly kind: string; readonly record: { readonly principalClass?: string } }[];
}

interface Traced {
  readonly traced: readonly { readonly read: readonly string[]; readonly outside: readonly string[] }[];
}

const NARROWED = "the answer stands in src";

const SCENARIO_TIMEOUT = 240_000;

// A narrowing rests on a trace, and strace runs on Linux alone.
describe.skipIf(!(await straceRuns()))(
  "narrowing: an agent or a person adopts a claim's traced inputs in the whole tree's place",
  () => {
    let run: ScenarioRun;
    const parsed = <T>(id: string): T => JSON.parse(run.raw.get(id)!) as T;
    const labelIn = (id: string) => parsed<Rendered>(id).claims.find((claim) => claim.statement === NARROWED)!.label;

    beforeAll(async () => {
      run = await runScenario(SCENARIO_DIR);
    }, SCENARIO_TIMEOUT);

    test("an adoption rests on a trace of what the claim read: none refuses it, and one that read outside the claim's input refuses it, naming what it read", () => {
      const untraced = JSON.parse(parsed<readonly { readonly text: string }[]>("adopt-untraced")[0]!.text);
      expect(untraced).toMatchObject({ reason: "no-evidence" });
      expect(parsed<Traced>("trace").traced).toMatchObject([{ read: ["src/answer.txt", "src/check.js"], outside: [] }]);
      expect(parsed<Traced>("trace-underdeclared").traced[0]!.outside).toStrictEqual([
        "docs/README.md",
        "docs/check.js",
      ]);
      const refusal = JSON.parse(parsed<readonly { readonly text: string }[]>("adopt-underdeclared")[0]!.text);
      expect(refusal).toMatchObject({
        reason: "undeclared-read",
        about: [expect.any(String), "docs/README.md", "docs/check.js"],
      });
    });

    test("an agent's adoption from the command line narrows a traced claim to the input it declares: a docs edit leaves it holding on its receipt, an edit under src stales it and, re-run, lapses it until traced and adopted again, the re-adoption superseding the lapsed one, and a withdrawal through MCP returns it to the whole tree", () => {
      expect(labelIn("render-unadopted")).toBe("open");
      const adopt = parsed<Adopted>("adopt");
      expect(adopt.minted.find(({ kind }) => kind === "attestation")!.record.principalClass).toBe("agent");

      const adopted = parsed<Why>("why-adopted");
      const adoption = adopt.adoption;
      expect(adopted.narrowing).toMatchObject({ state: "adopted", adoption, dropped: ["tree"] });

      expect(labelIn("render-readme-edited")).toBe("holds");
      expect(parsed<Status>("status-narrowed").decidedBy.id).toBe(adopted.runs[0]!.id);
      expect(parsed<Why>("why-narrowed").narrowing).toMatchObject({ state: "adopted", adoption });
      expect(labelIn("render-src-edited")).toBe("open");

      expect(parsed<{ readonly narrowing: Narrowing }>("status-lapsed").narrowing).toMatchObject({
        state: "lapsed",
        adoption,
      });
      expect(parsed<Why>("why-lapsed").narrowing).toMatchObject({ state: "lapsed", adoption });
      const readopt = parsed<{ readonly adoption: string; readonly supersedes: readonly string[] }>("readopt");
      expect(readopt.supersedes).toStrictEqual([adoption]);
      const readopted = readopt.adoption;
      expect(parsed<{ readonly narrowing: Narrowing }>("status-readopted").narrowing).toMatchObject({
        state: "adopted",
        adoption: readopted,
      });

      const withdrawal = parsed<{ readonly adoption: string; readonly supersedes: readonly string[] }>("withdraw");
      expect(withdrawal.supersedes).toStrictEqual([readopted]);
      expect(parsed<{ readonly narrowing: Narrowing }>("status-withdrawn").narrowing).toMatchObject({
        state: "withdrawn",
        adoption: withdrawal.adoption,
      });
      expect(parsed<Why>("why-withdrawn").narrowing).toMatchObject({ state: "withdrawn", dropped: [] });
      expect(labelIn("render-withdrawn")).toBe("open");
    });
  },
);
