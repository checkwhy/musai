import { fileURLToPath } from "node:url";
import { versionString } from "@musai/records";
import { describe, expect, test } from "vitest";
import { ENVELOPE_PROTOCOL, type EnvelopeResponse, kernelPoint } from "../src/rule/envelope.js";
import { InProcessHost } from "../src/rule/host.js";

/** The templates pack's own module, loaded as its source, as a host loads any bundle. */
const MODULE_PATH = fileURLToPath(new URL("../../scenarios/templates/modules/strings/module.ts", import.meta.url));
const TEMPLATE = "fixture-strings/locales";
const RULE = "fixture-strings/translates";

describe("the template's rule, run as a host runs any bundle", () => {
  async function invoked(input: unknown): Promise<EnvelopeResponse> {
    const entry = {
      kind: "rule",
      id: RULE,
      version: versionString("1"),
      input: true,
      output: true,
      documentation: "the template's rule",
    };
    const host = new InProcessHost();
    try {
      const loaded = await host.load(MODULE_PATH, "invoke");
      const { response } = await host.invoke(
        loaded,
        { protocol: ENVELOPE_PROTOCOL, contribution: "rule", id: RULE, version: entry.version, input },
        { entry, point: kernelPoint("rule")! },
      );
      return response;
    } finally {
      await host.close();
    }
  }

  const conditions = { object: "strings/fi.json", [RULE]: "strings/fi.json", template: TEMPLATE };

  test("with no evidence it asks for one run over the tree, naming the item's file", async () => {
    expect(await invoked({ claimId: "sha256:00", conditions, evidence: [] })).toMatchObject({
      ok: true,
      output: {
        kind: "request",
        needs: [{ kind: "run", recipe: { command: ["node", "-e", expect.any(String), "strings/fi.json"] } }],
      },
    });
  });

  test("it holds on a clean exit and fails on any other, naming what the run said", async () => {
    const evidence = (exitCode: number, output: string) => [{ runId: "sha256:01", exitCode, output }];
    const held = await invoked({ claimId: "sha256:00", conditions, evidence: evidence(0, "") });
    const failed = await invoked({ claimId: "sha256:00", conditions, evidence: evidence(1, "missing farewell") });
    expect(held).toMatchObject({ ok: true, output: { kind: "verdict", label: "holds" } });
    expect(failed).toMatchObject({
      ok: true,
      output: { kind: "verdict", label: "fails", reason: "strings/fi.json: missing farewell" },
    });
  });
});
