import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runScenario, type ScenarioRun } from "@musai/test-support";
import { beforeAll, describe, expect, test } from "vitest";

const SCENARIO_TIMEOUT = 240_000;

interface Minted {
  readonly minted: readonly {
    readonly kind: string;
    readonly record: {
      readonly conditions?: Readonly<Record<string, unknown>>;
      readonly evidence?: readonly { readonly selector: { readonly parser: string; readonly key: string } }[];
    };
  }[];
}

interface Status {
  readonly label: string;
  readonly reason?: string;
  readonly detail?: string;
}

interface Refusal {
  readonly detail: string;
}

describe("a module's claim backed by the words it was read from", () => {
  let run: ScenarioRun;
  const parsed = <T>(id: string): T => JSON.parse(run.raw.get(id)!) as T;

  beforeAll(async () => {
    run = await runScenario(dirname(fileURLToPath(import.meta.url)));
  }, SCENARIO_TIMEOUT);

  test("keeps the quote as the claim's evidence, read by the kernel and never by the module", () => {
    const claim = parsed<Minted>("quoted").minted.find((item) => item.kind === "claim")!;
    expect(claim.record.evidence).toEqual([
      expect.objectContaining({
        selector: expect.objectContaining({
          parser: "quote",
          key: "harbour.txt#:~:text=The%20ferry%20left%20the%20north%20berth",
        }),
      }),
    ]);
    expect(claim.record.conditions).toHaveProperty(["musai.core/read"]);
  });

  test("refuses words the source does not read, naming the nearest it does", () => {
    expect(parsed<Refusal>("misquoted").detail).toContain(
      'the text does not read the quoted words; the nearest it reads is "two crates"',
    );
  });

  test("refuses a read under a preview, which writes nothing", () => {
    expect(parsed<Refusal>("previewed").detail).toContain("refusing --read-from with --plan");
  });

  test("takes the same sources over MCP", () => {
    const claim = parsed<Minted>("over-mcp").minted.find((item) => item.kind === "claim")!;
    expect(claim.record.evidence).toHaveLength(1);
  });

  test("holds while the source reads the quote, and reads stale once its words change", () => {
    expect(parsed<Status>("holds").label).toBe("holds");
    expect(parsed<Status>("stale")).toMatchObject({ label: "open", reason: "stale" });
    expect(parsed<Status>("stale").detail).toContain('it reads "The ferry left the south berth"');
    expect(parsed<Status>("unmoved").label).toBe("holds");
  });

  test("lands a batch's moments and facts in one call, each fact backed by its own quote", () => {
    const claims = parsed<Minted>("imported").minted.filter((item) => item.kind === "claim");
    expect(claims).toHaveLength(3);
    expect(claims.slice(1).map((claim) => claim.record.evidence?.map(({ selector }) => selector.key))).toEqual([
      ["harbour.txt#:~:text=at%20six%2C%20as%20it%20did%20every%20morning"],
      ["harbour.txt#:~:text=never%20a%20minute%20late"],
    ]);
    expect(parsed<Status>("imported-unmoved").label).toBe("holds");
  });

  test("refuses a whole batch for one misquote or one refused fact, naming the item, and lands none of it", () => {
    expect(parsed<Refusal>("import-misquoted").detail).toContain("the nearest it reads is");
    expect(parsed<Refusal>("import-refused").detail).toContain("facts[1] is refused, so nothing of the batch lands");
    const held = parsed<{ readonly data: { readonly holdings: readonly { readonly predicate: string }[] } }>(
      "after-refusals",
    ).data.holdings.map(({ predicate }) => predicate);
    expect(held).not.toContain("leaves");
    expect(held).toContain("departs");
  });

  test("reads a character's later word against an earlier one as contested, while the narration or the same voice replaces it", () => {
    type Held = {
      readonly data: {
        readonly holdings: readonly {
          readonly predicate: string;
          readonly values: readonly string[];
          readonly contested: boolean;
        }[];
      };
    };
    const slot = (id: string, predicate: string) =>
      parsed<Held>(id).data.holdings.find((holding) => holding.predicate === predicate);
    expect(slot("heard", "departs")).toMatchObject({ values: ["seven", "six"], contested: true });
    expect(slot("heard", "master")).toMatchObject({ values: ["Ola"], contested: false });
    expect(slot("narrated", "departs")).toMatchObject({ values: ["eight"], contested: false });
  });
});
