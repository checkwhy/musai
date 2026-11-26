import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ContributionEntry, RecordKind } from "@musai/records";
import { KIND_CONTRACTS, RECORD_KINDS, versionString } from "@musai/records";
import { gatewaySource } from "@musai/test-support";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { ENVELOPE_PROTOCOL, type EnvelopeResponse, kernelPoint, type PlannedRecord } from "../src/rule/envelope.js";
import { InProcessHost } from "../src/rule/host.js";

/** A pack's operation answering whatever plan its `answer` argument names; its arguments are
 * the ones its own entry declares, wrapped beside the answers to any queries it asked. */
const ANSWERS_A_PLAN_BODY = [
  "      const args = input.arguments;",
  "      if (args.answer === 'puts') {",
  "        return { put: args.puts, attest: [], needs: [] };",
  "      }",
  "      if (args.answer === 'asks') {",
  "        return input.answers.length === 0",
  "          ? { kind: 'request', queries: [{ id: 'fixture-operation-point/rows', input: {} }] }",
  "          : { put: [{ kind: 'claim', value: { rows: input.answers[0].rows } }], attest: [], needs: [] };",
  "      }",
  "      if (args.answer === 'fourth-field') {",
  "        return { put: [], attest: [], needs: [], principal: 'someone' };",
  "      }",
  "      return {",
  "        put: [{ kind: 'claim', value: { echoed: args.subject } }],",
  "        attest: [{ subject: { put: 0 }, purpose: 'made' }],",
  "        needs: [],",
  "      };",
].join("\n");

const ENTRY: ContributionEntry = {
  kind: "operation",
  id: "fixture-operation-point/stamps",
  version: versionString("1"),
  input: {
    type: "object",
    additionalProperties: false,
    required: ["subject", "answer"],
    properties: {
      subject: { type: "string" },
      answer: { enum: ["well-formed", "puts", "asks", "fourth-field"] },
      puts: { type: "array" },
    },
  },
  output: true,
  documentation: "answers the plan its own argument names",
  effect: "write",
  authority: null,
};

const CONTRIBUTION = { entry: ENTRY, point: kernelPoint("operation")! };

/** A `put` entry the boundary admits by shape. */
function wellFormedPut(kind: RecordKind): PlannedRecord {
  return { kind, value: {} };
}

describe("a contributed operation is invoked with its own arguments and answers a plan the kernel checks at the boundary", () => {
  let scratchDir: string;
  let modulePath: string;

  beforeAll(async () => {
    scratchDir = await mkdtemp(join(tmpdir(), "musai-operation-point-"));
    modulePath = join(scratchDir, "answers-a-plan.ts");
    await writeFile(modulePath, gatewaySource("invoke", ANSWERS_A_PLAN_BODY));
  });

  afterAll(async () => {
    await rm(scratchDir, { recursive: true, force: true });
  });

  async function throughTheHost(
    args: Record<string, unknown>,
    answers: readonly unknown[] = [],
  ): Promise<Map<string, EnvelopeResponse>> {
    const input = { arguments: args, answers };
    const responses = new Map<string, EnvelopeResponse>();
    {
      const host = new InProcessHost();
      try {
        const loaded = await host.load(modulePath, "invoke");
        const { response } = await host.invoke(
          loaded,
          { protocol: ENVELOPE_PROTOCOL, contribution: ENTRY.kind, id: ENTRY.id, version: ENTRY.version, input },
          CONTRIBUTION,
        );
        responses.set("in-process", response);
      } finally {
        await host.close?.();
      }
    }
    return responses;
  }

  test("arguments its own entry accepts reach the pack, and a well-formed plan crosses back", async () => {
    const responses = await throughTheHost({ subject: "the thing asked about", answer: "well-formed" });

    for (const [host, response] of responses) {
      expect(response, host).toMatchObject({
        ok: true,
        output: {
          put: [{ kind: "claim", value: { echoed: "the thing asked about" } }],
          attest: [{ subject: { put: 0 }, purpose: "made" }],
          needs: [],
        },
      });
    }
  });

  test("an operation may ask its module's queries before it plans, and plans from the rows answered", async () => {
    const asking = await throughTheHost({ subject: "x", answer: "asks" });
    for (const [host, response] of asking) {
      expect(response, host).toMatchObject({
        ok: true,
        output: { kind: "request", queries: [{ id: "fixture-operation-point/rows", input: {} }] },
      });
    }

    const rows = [{ name: "a row the fold holds" }];
    const answered = await throughTheHost({ subject: "x", answer: "asks" }, [
      { id: "fixture-operation-point/rows", input: {}, rows },
    ]);
    for (const [host, response] of answered) {
      expect(response, host).toMatchObject({ ok: true, output: { put: [{ kind: "claim", value: { rows } }] } });
    }
  });

  test("arguments its entry does not accept are refused as invalid input, though the call wraps them", async () => {
    const responses = await throughTheHost({ subject: "x", answer: "no such answer" });
    for (const [host, response] of responses) {
      expect(response, host).toMatchObject({ ok: false, error: { code: "invalid-input" } });
    }
  });

  test("a plan putting one record of each kind a pack may draft crosses back whole", async () => {
    const puts = RECORD_KINDS.filter((kind) => KIND_CONTRACTS[kind].packMayDraft).map(wellFormedPut);
    const responses = await throughTheHost({ subject: "x", answer: "puts", puts });

    for (const [host, response] of responses) {
      expect(response, host).toMatchObject({ ok: true, output: { put: puts } });
    }
  });

  test("a plan asking the kernel to salt each kind a pack may draft crosses back whole", async () => {
    const puts = RECORD_KINDS.filter((kind) => KIND_CONTRACTS[kind].packMayDraft).map((kind) => ({
      ...wellFormedPut(kind),
      salt: true,
    }));
    const responses = await throughTheHost({ subject: "x", answer: "puts", puts });

    for (const [host, response] of responses) {
      expect(response, host).toMatchObject({ ok: true, output: { put: puts } });
    }
  });

  test("a plan naming anything but true for a salt is refused as invalid output, naming the entry's salt", async () => {
    const puts = [{ ...wellFormedPut("claim"), salt: "5a".repeat(32) }];
    const responses = await throughTheHost({ subject: "x", answer: "puts", puts });

    for (const [host, response] of responses) {
      expect(response.ok, host).toBe(false);
      if (!response.ok) {
        const paths = (response.error.data as { errors: { instancePath: string }[] }).errors.map(
          (error) => error.instancePath,
        );
        expect(paths, host).toContain("/put/0/salt");
      }
    }
  });

  test("a plan putting a ruling, a run or any kind whose contract lets no pack draft one is refused as invalid output, naming each such entry's kind and no other entry", async () => {
    const puts = RECORD_KINDS.map(wellFormedPut);
    const responses = await throughTheHost({ subject: "x", answer: "puts", puts });

    for (const [host, response] of responses) {
      expect(response.ok, host).toBe(false);
      if (!response.ok) {
        expect(response.error.code, host).toBe("invalid-output");
        const paths = (response.error.data as { errors: { instancePath: string }[] }).errors.map(
          (error) => error.instancePath,
        );
        for (const [index, { kind }] of puts.entries()) {
          if (KIND_CONTRACTS[kind].packMayDraft) {
            expect(
              paths.filter((path) => path === `/put/${index}` || path.startsWith(`/put/${index}/`)),
              `${host}: ${kind}`,
            ).toEqual([]);
          } else {
            expect(paths, `${host}: ${kind}`).toContain(`/put/${index}/kind`);
          }
        }
      }
    }
    expect(RECORD_KINDS.filter((kind) => !KIND_CONTRACTS[kind].packMayDraft)).toEqual(
      expect.arrayContaining(["ruling", "run"]),
    );
  });

  test("a plan carrying a field beyond put, attest and needs is refused as invalid output, naming the field", async () => {
    const responses = await throughTheHost({ subject: "x", answer: "fourth-field" });

    for (const [host, response] of responses) {
      expect(response.ok, host).toBe(false);
      if (!response.ok) {
        expect(response.error.code, host).toBe("invalid-output");
        const errors = (response.error.data as { errors: { instancePath: string; params: Record<string, unknown> }[] })
          .errors;
        expect(errors, host).toContainEqual(
          expect.objectContaining({ instancePath: "", params: { additionalProperty: "principal" } }),
        );
      }
    }
  });
});
