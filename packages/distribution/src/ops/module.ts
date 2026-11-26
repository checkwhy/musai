import type { OperationDescriptor } from "@musai/api-core";
import { attestOwn, installRemedy, OperationError, openWorkspace, scopeStoreOf, signerFor } from "@musai/api-core";
import type { buildModule, Mismatch, TestReport } from "@musai/devkit";
import { ANY_SCOPE, exitCodeForClass, versionString } from "@musai/records";
import { may } from "@musai/trust";

const MISMATCH_IDENTITY = {
  module: { type: "string" },
  contribution: { type: "string" },
  fixture: { type: "string" },
} as const;

const TEST_REPORT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["module", "results", "ok"],
  properties: {
    module: { type: "string" },
    ok: { type: "boolean" },
    results: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["host", "contribution", "fixture", "status", "mismatches"],
        properties: {
          host: { type: "string" },
          contribution: { type: "string" },
          fixture: { type: "string" },
          status: { enum: ["pass", "fail", "updated", "skipped"] },
          message: { type: "string" },
          mismatches: {
            type: "array",
            items: {
              oneOf: [
                {
                  type: "object",
                  additionalProperties: false,
                  required: [...Object.keys(MISMATCH_IDENTITY), "half", "path", "byteOffset", "expected", "actual"],
                  properties: {
                    ...MISMATCH_IDENTITY,
                    half: { const: "response" },
                    path: { type: "string" },
                    byteOffset: { type: "integer" },
                    // A golden's response is whatever JSON value the contribution answered.
                    expected: true,
                    actual: true,
                  },
                },
                {
                  type: "object",
                  additionalProperties: false,
                  required: [...Object.keys(MISMATCH_IDENTITY), "half", "missing", "extra"],
                  properties: {
                    ...MISMATCH_IDENTITY,
                    half: { const: "reads" },
                    missing: { type: "array", items: { type: "string" } },
                    extra: { type: "array", items: { type: "string" } },
                  },
                },
              ],
            },
          },
        },
      },
    },
  },
} as const;

export interface ModuleBuildInput {
  readonly dir: string;
  readonly sourceGitDir?: string;
  /** The private key the install is attested under, where the call names one. */
  readonly key?: string;
}

export interface ModuleBuildOutput {
  readonly moduleRecordId: string;
  readonly bundleId: string;
}

/** `module.build@1`: builds a module and installs it, with its derived manifest and its receipt. */
export const moduleBuild: OperationDescriptor<ModuleBuildInput, ModuleBuildOutput> = {
  id: "module.build",
  version: versionString("1"),
  input: {
    type: "object",
    additionalProperties: false,
    required: ["dir"],
    properties: {
      dir: { type: "string" },
      sourceGitDir: { type: "string" },
      key: { type: "string" },
    },
  },
  output: {
    type: "object",
    additionalProperties: false,
    required: ["moduleRecordId", "bundleId"],
    properties: {
      moduleRecordId: { type: "string" },
      bundleId: { type: "string" },
    },
  },
  effect: "performs",
  authority: null,
  plans: false,
  reasons: ["head-moved", "invalid-input", "workspace-incomplete"],
  documentation:
    "Builds a module's source and installs it in this workspace: its bundle, a manifest nobody wrote, and a receipt.",
  paths: ["dir", "sourceGitDir", "key"],
  cli: {
    verb: "build",
    positional: ["dir"],
    flags: ["sourceGitDir", "key"],
    describe: "build a module's source and install it in this workspace, with a manifest nobody wrote and a receipt",
    group: "module",
  },
  renderText: (output) => `${output.moduleRecordId}\n${output.bundleId}`,
  exitCode: () => 0,
  async handler(input, context) {
    const store = scopeStoreOf(context);
    const opened = await openWorkspace(context);
    let result: Awaited<ReturnType<typeof buildModule>>;
    try {
      // Refused before anything lands: an install no installer signs would never count.
      const signer = await signerFor(opened, context, input.key);
      if (!may(opened.matrix, signer.principal, "install", ANY_SCOPE)) {
        throw new OperationError({
          reason: "not-authorised",
          about: [signer.principal, "install"],
          detail: `refusing to install ${input.dir}: ${signer.principal}, the key this call signs with, holds no install grant, so its install would not count; ${installRemedy(opened.matrix)}`,
        });
      }
      const { buildModule } = await import("@musai/devkit");
      result = await buildModule(input.dir, store, {
        blobs: opened.blobs,
        index: opened.index,
        sourceGitDir: input.sourceGitDir,
        now: context.now,
      });
      await attestOwn(opened, context, result.moduleRecordId, "made", input.key);
    } finally {
      opened.close();
    }

    return { moduleRecordId: result.moduleRecordId, bundleId: result.bundleId };
  },
};

export interface ModuleTestInput {
  readonly dir: string;
  readonly record?: boolean;
  readonly update?: boolean;
}

function formatMismatch(mismatch: Mismatch): string {
  if (mismatch.half === "response") {
    return `  response at ${mismatch.path}, byte ${mismatch.byteOffset}: expected ${JSON.stringify(mismatch.expected)}, got ${JSON.stringify(mismatch.actual)}`;
  }
  const missing = mismatch.missing?.length ? `missing ${mismatch.missing.join(", ")}` : "";
  const extra = mismatch.extra?.length ? `extra ${mismatch.extra.join(", ")}` : "";
  return `  read-log: ${[missing, extra].filter((part) => part.length > 0).join("; ")}`;
}

function renderModuleTestText(report: TestReport): string {
  const lines: string[] = [];
  for (const result of report.results) {
    lines.push(`${result.status} ${result.host} ${result.contribution} ${result.fixture}`);
    if (result.message !== undefined) {
      lines.push(`  ${result.message}`);
    }
    for (const mismatch of result.mismatches) {
      lines.push(formatMismatch(mismatch));
    }
  }
  return lines.join("\n");
}

/** `module.test@1`: runs a module's fixtures against the real evaluation. */
export const moduleTest: OperationDescriptor<ModuleTestInput, TestReport> = {
  id: "module.test",
  version: versionString("1"),
  input: {
    type: "object",
    additionalProperties: false,
    required: ["dir"],
    properties: {
      dir: { type: "string" },
      record: { type: "boolean" },
      update: { type: "boolean" },
    },
  },
  output: TEST_REPORT_SCHEMA,
  effect: "performs",
  authority: null,
  plans: false,
  reasons: ["head-moved", "invalid-input"],
  documentation: "Runs a module's own fixtures against the real evaluation, performing switched off unless recording.",
  paths: ["dir"],
  cli: {
    verb: "test",
    group: "module",
    positional: ["dir"],
    flags: ["record", "update"],
    describe: "run a module's own fixtures against the real evaluation, performing switched off",
  },
  renderText: renderModuleTestText,
  exitCode: (output) => (output.ok ? 0 : exitCodeForClass("unheld")),
  async handler(input, context) {
    const { runModuleTests } = await import("@musai/devkit");
    return runModuleTests(input.dir, { record: input.record, update: input.update, now: context.now });
  },
};
