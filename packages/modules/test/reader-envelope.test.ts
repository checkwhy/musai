import { type ContributionEntry, versionString } from "@musai/records";
import { describe, expect, test } from "vitest";
import { ENVELOPE_PROTOCOL, kernelPoint, validateEnvelopeInput, validateEnvelopeOutput } from "../src/rule/envelope.js";

const READER: ContributionEntry = {
  kind: "reader",
  id: "pack/at",
  version: versionString("1"),
  input: {
    type: "object",
    additionalProperties: false,
    required: ["at"],
    properties: { at: { type: "string" } },
  },
  output: true,
  documentation: "what holds at a coordinate",
};

const invoked = { entry: READER, point: kernelPoint("reader")! };

function call(input: unknown) {
  return validateEnvelopeInput(invoked, {
    protocol: ENVELOPE_PROTOCOL,
    contribution: "reader",
    id: READER.id,
    version: READER.version,
    input,
  });
}

describe("a reader at the module boundary", () => {
  test("its manifest schema holds the caller's arguments, which the kernel's call wraps", () => {
    expect(call({ arguments: { at: "day-1" }, answers: [] }).ok).toBe(true);
    expect(call({ arguments: { at: "day-1" }, answers: [{ id: "pack/facts", input: {}, rows: [{}] }] }).ok).toBe(true);
  });

  test("refuses arguments its manifest schema does not admit", () => {
    expect(call({ arguments: { at: "day-1", stray: true }, answers: [] })).toMatchObject({
      ok: false,
      error: { code: "invalid-input" },
    });
  });

  test("refuses a call that is not the kernel's wrapping", () => {
    expect(call({ at: "day-1" })).toMatchObject({ ok: false, error: { code: "invalid-input" } });
  });

  test("answers by asking for queries or with a sentence and its data, and writes nothing", () => {
    expect(validateEnvelopeOutput(invoked, { kind: "request", queries: [{ id: "pack/facts", input: {} }] }).ok).toBe(
      true,
    );
    expect(validateEnvelopeOutput(invoked, { kind: "answer", text: "nothing holds", data: [] }).ok).toBe(true);
    expect(validateEnvelopeOutput(invoked, { kind: "request", queries: [] }).ok).toBe(false);
    expect(validateEnvelopeOutput(invoked, { put: [], attest: [], needs: [] }).ok).toBe(false);
  });

  test("asks the kernel for the caller's files, and is handed them back with its arguments", () => {
    const asked = { kind: "request", reads: [{ path: "canon", suffixes: [".canon"] }] };
    expect(validateEnvelopeOutput(invoked, asked).ok).toBe(true);
    expect(validateEnvelopeOutput(invoked, { kind: "request" }).ok).toBe(false);
    expect(validateEnvelopeOutput(invoked, { kind: "request", reads: [] }).ok).toBe(false);
    const files = [{ path: "canon/world.canon", text: "world harbour\n" }];
    expect(call({ arguments: { at: "day-1" }, answers: [], files }).ok).toBe(true);
  });
});
