import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IndexDb } from "@musai/fold";
import { installModule } from "@musai/modules";
import { type ContributionEntry, recordId, versionString } from "@musai/records";
import { initWorkspace, Store } from "@musai/store";
import {
  blobStoreOf,
  FIXTURE_CORE,
  fixedClock,
  manifestWithContributions,
  placeWorkspaceKey,
  vouchInstall,
} from "@musai/test-support";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { invokeContribution } from "../src/contribution.js";
import { OperationError } from "../src/errors.js";
import { openWorkspace } from "../src/open-workspace.js";
import { validateAgainstSchema } from "../src/registry.js";

const MODULE_NAME = "asking";
const now = fixedClock("2026-08-31T00:00:00.000Z");

const QUERY: ContributionEntry = {
  kind: "query",
  id: `${MODULE_NAME}/records`,
  version: versionString("1"),
  input: {
    type: "object",
    additionalProperties: false,
    required: [],
    properties: { kind: { type: ["string", "null"] } },
    statement: "SELECT id, kind FROM records WHERE :kind IS NULL OR kind = :kind ORDER BY id ASC",
    tables: ["records"],
  },
  output: {
    type: "object",
    additionalProperties: false,
    required: ["rows"],
    properties: {
      rows: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["id", "kind"],
          properties: { id: { type: "string" }, kind: { type: "string" } },
        },
      },
    },
  },
  documentation: "the records this workspace holds, by kind",
};

/** The records this workspace holds, each with who stands behind it as the kernel verifies it. */
const AUTHORS: ContributionEntry = {
  kind: "query",
  id: `${MODULE_NAME}/authors`,
  version: versionString("1"),
  input: {
    type: "object",
    additionalProperties: false,
    required: [],
    properties: {},
    statement:
      "SELECT id AS record, kind, 'forged' AS author, 'forged' AS shown, '[]' AS grants FROM records ORDER BY id ASC",
    tables: ["records"],
    attested: { record: "record", principal: "author", shown: "shown", actions: "grants" },
  },
  output: {
    type: "object",
    additionalProperties: false,
    required: ["rows"],
    properties: {
      rows: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["record", "kind", "author", "shown", "grants"],
          properties: {
            record: { type: "string" },
            kind: { type: "string" },
            author: { type: ["string", "null"] },
            shown: { type: ["string", "null"] },
            grants: { type: ["string", "null"] },
          },
        },
      },
    },
  },
  documentation: "the records this workspace holds, by who stands behind each",
};

/** A `data` contribution at a point other than a query: read by its own registry, never called. */
const SLOT: ContributionEntry = {
  kind: "slot",
  id: `${MODULE_NAME}/a-slot`,
  version: versionString("1"),
  input: { layers: ["project"], hasDefault: false },
  output: { type: "string" },
  documentation: "a slot declaration",
};

describe("a contribution answered from the fold rather than through a host", () => {
  let workspace: string;

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "musai-query-contribution-"));
    await initWorkspace(workspace, { now });
    const gitDir = join(workspace, ".musai");
    await placeWorkspaceKey(gitDir, now);
    const store = new Store({ ctx: { gitDir }, scope: "default", now });
    using index = new IndexDb(":memory:");
    await index.fold(store);
    const { moduleRecordId } = await installModule(
      MODULE_NAME,
      versionString("1.0.0"),
      manifestWithContributions([SLOT, AUTHORS, QUERY]),
      new TextEncoder().encode(`bundle for ${MODULE_NAME}`),
      recordId({ marker: `build-for-${MODULE_NAME}` }),
      store,
      blobStoreOf(workspace),
      index,
    );
    await vouchInstall(store, moduleRecordId);
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  test("answers a query's rows under the shape its own output declares", async () => {
    using opened = await openWorkspace({ core: FIXTURE_CORE, workspace, scope: "default", now });

    const answered = await invokeContribution(opened, MODULE_NAME, QUERY, { kind: "module" });

    expect(answered).toMatchObject({ ok: true, diagnostics: [] });
    const rows = (answered as { output: { rows: Array<Record<string, unknown>> } }).output.rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]!["kind"]).toBe("module");
    // A surface checks the answer against the declared output before handing it on.
    expect(
      validateAgainstSchema(QUERY.output as Record<string, unknown>, (answered as { output: unknown }).output).ok,
    ).toBe(true);
  });

  test("binds a parameter the caller left out as nothing, rather than refusing the call", async () => {
    using opened = await openWorkspace({ core: FIXTURE_CORE, workspace, scope: "default", now });

    const answered = await invokeContribution(opened, MODULE_NAME, QUERY, {});

    const rows = (answered as { output: { rows: Array<{ kind: string }> } }).output.rows;
    expect(rows.map((row) => row.kind).sort()).toEqual(["attestation", "module"]);
  });

  test("answers an attested column with the principal whose signature backs the record, never the row's own word", async () => {
    using opened = await openWorkspace({ core: FIXTURE_CORE, workspace, scope: "default", now });

    const answered = await invokeContribution(opened, MODULE_NAME, AUTHORS, {});

    const rows = (answered as { output: { rows: Array<Record<string, string | null>> } }).output.rows;
    const module = rows.find((row) => row["kind"] === "module")!;
    const attestation = rows.find((row) => row["kind"] === "attestation")!;
    expect(module["author"]).toMatch(/^key:SHA256:/);
    expect(module["shown"]).toContain(module["author"]!);
    expect(JSON.parse(module["grants"]!)).toContain("set-aside");
    expect([attestation["author"], attestation["shown"], attestation["grants"]]).toEqual([null, null, null]);
  });

  test("refuses by name a data contribution at a point nothing invokes", async () => {
    using opened = await openWorkspace({ core: FIXTURE_CORE, workspace, scope: "default", now });

    const refusal = await invokeContribution(opened, MODULE_NAME, SLOT, {}).then(
      (response) => response,
      (error: unknown) => error,
    );

    expect(refusal instanceof OperationError).toBe(true);
    if (refusal instanceof OperationError) {
      expect(refusal.reason).toBe("no-such-record");
      expect(refusal.about).toEqual([SLOT.id, "slot"]);
    }
  });

  test("validates a call against a parameter schema carrying the statement and the tables, which the validator ignores", () => {
    // The annotations ride on the validating schema and must not change what it admits.
    expect(validateAgainstSchema(QUERY.input as Record<string, unknown>, { kind: "module" }).ok).toBe(true);
    expect(validateAgainstSchema(QUERY.input as Record<string, unknown>, { kind: null }).ok).toBe(true);
    expect(validateAgainstSchema(QUERY.input as Record<string, unknown>, { kind: 7 }).ok).toBe(false);
    expect(validateAgainstSchema(QUERY.input as Record<string, unknown>, { unknown: "x" }).ok).toBe(false);
  });
});
