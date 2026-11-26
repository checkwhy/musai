import { join } from "node:path";
import type { OperationDescriptor, Workspace } from "@musai/api-core";
import { openWorkspace, otherBuilds } from "@musai/api-core";
import { CODE_CLASSES, type CodeClass, exitCodeForClass, TrustFileError, versionString } from "@musai/records";
import { MUSAI_DIR } from "@musai/store";
import { POLICY_KEYS, type Policy } from "@musai/trust";
import { claudeCodeHere, claudeHooksCheck } from "../claude-hooks.js";
import { type LocalCheck, localChecks, machineChecks, trustFileChecks } from "../doctor/local-checks.js";
import { enumerateRequirements, type RequirementReport } from "../doctor/requirements.js";
import { trustSummary } from "../doctor/trust-summary.js";

export type DoctorRunInput = Record<string, never>;

export interface ExitCodeRow {
  readonly code: number;
  readonly class: CodeClass | null;
  readonly description: string;
}

export interface DoctorRunOutput {
  readonly requirements: readonly RequirementReport[];
  readonly local: readonly LocalCheck[];
  /** `null` where the trust branch could not be read, so no policy is known to be in force. */
  readonly policy: Policy | null;
  /** What the workspace's trust amounts to, in a few sentences; `null` where it is unread. */
  readonly trust: string | null;
  readonly exitCodes: readonly ExitCodeRow[];
}

/** The exit-code table; a code is its class's index in `CODE_CLASSES` plus one. */
const EXIT_CODE_DESCRIPTIONS: Record<CodeClass, string> = {
  bug: "report a bug — the kernel itself failed",
  invocation: "fix the invocation",
  workspace: "fix the workspace",
  refold: "re-fold and retry — the head moved",
  authority: "ask someone with the role",
  requirement: "install something",
  unheld: "read the report — a claim fails, is stale or is open, or a module's own test does not hold",
};

// A machine row (the canary, the container engine) is routine to fail and never sets the exit.
const WORKSPACE_ROWS: ReadonlySet<string> = new Set([
  "record-layout",
  "blob-store",
  "key-file",
  "bindings-file",
  "binding-paths",
  "checkouts-file",
  "enclosing-repository",
  "contributed-declarations",
  "requirement-entries",
  "published-key",
  "trust-files",
  "forked-slots",
]);

function exitCodeTable(): readonly ExitCodeRow[] {
  const rows: ExitCodeRow[] = [{ code: 0, class: null, description: "nothing — it worked" }];
  CODE_CLASSES.forEach((codeClass, index) => {
    rows.push({ code: index + 1, class: codeClass, description: EXIT_CODE_DESCRIPTIONS[codeClass] });
  });
  return rows;
}

function renderRequirementLine(report: RequirementReport): string {
  if (report.refusal !== null) {
    return `!!      ${report.binary}  (${report.declaredBy}) — ${report.refusal}`;
  }
  if (!report.resolved) {
    return `absent  ${report.binary}  (${report.declaredBy}) — ${report.install}`;
  }
  const version = report.version !== null ? ` ${report.version}` : "";
  if (report.satisfiesVersion === false) {
    return `!!      ${report.binary}${version}  (${report.declaredBy}) — ${report.declaredBy} needs ${report.versionPredicate}: ${report.install}`;
  }
  // An unevaluable constraint is reported unjudged, never passed.
  if (report.versionPredicate !== null && report.satisfiesVersion === null) {
    return `??      ${report.binary}${version}  (${report.declaredBy}) — ${report.versionPredicate} is not a constraint this kernel can check`;
  }
  return `ok      ${report.binary}${version}  (${report.declaredBy})  ${report.digest}`;
}

function renderLocalLine(check: LocalCheck): string {
  return `${check.ok ? "ok" : "!!"}      ${check.name}: ${check.detail}`;
}

function renderPolicyLines(policy: Policy | null): string[] {
  if (policy === null) {
    return ["(unread: the trust branch does not parse)"];
  }
  return POLICY_KEYS.map((key) => `${key}  ${JSON.stringify(policy[key])}`);
}

function renderDoctorText(output: DoctorRunOutput): string {
  const requirementLines = output.requirements.map(renderRequirementLine);
  const localLines = output.local.map(renderLocalLine);
  const exitLines = output.exitCodes.map((row) => `${row.code}  ${row.description}`);
  return [
    "## Requirements",
    ...(requirementLines.length > 0 ? requirementLines : ["(no requirement declared by an installed module)"]),
    "",
    "## Local checks",
    ...localLines,
    "",
    "## Trust",
    output.trust ?? "(unread: the trust branch does not parse)",
    "",
    "## Policy",
    ...renderPolicyLines(output.policy),
    "",
    "## Exit codes",
    ...exitLines,
  ].join("\n");
}

/** `doctor.run@2`: local tooling, local checks, the policy in force and the exit codes. It reads
 * a bundle's requirements, so it is never a second inventory, and is safe to paste in an issue. */
export const doctorRun: OperationDescriptor<DoctorRunInput, DoctorRunOutput> = {
  id: "doctor.run",
  version: versionString("2"),
  input: {
    type: "object",
    additionalProperties: false,
    properties: {},
  },
  output: {
    type: "object",
    additionalProperties: false,
    required: ["requirements", "local", "policy", "trust", "exitCodes"],
    properties: {
      requirements: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: [
            "binary",
            "resolved",
            "digest",
            "version",
            "versionPredicate",
            "satisfiesVersion",
            "declaredBy",
            "neededBy",
            "install",
            "refusal",
          ],
          properties: {
            binary: { type: "string" },
            resolved: { type: "boolean" },
            digest: { type: ["string", "null"] },
            version: { type: ["string", "null"] },
            versionPredicate: { type: ["string", "null"] },
            satisfiesVersion: { type: ["boolean", "null"] },
            declaredBy: { type: "string" },
            neededBy: { type: "string" },
            install: { type: "string" },
            refusal: { type: ["string", "null"] },
          },
        },
      },
      local: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["name", "ok", "detail"],
          properties: {
            name: { type: "string" },
            ok: { type: "boolean" },
            detail: { type: "string" },
          },
        },
      },
      policy: { type: ["object", "null"] },
      trust: { type: ["string", "null"] },
      exitCodes: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["code", "class", "description"],
          properties: {
            code: { type: "integer" },
            class: { type: ["string", "null"] },
            description: { type: "string" },
          },
        },
      },
    },
  },
  effect: "read",
  authority: null,
  plans: true,
  reasons: [],
  documentation:
    "Reports whether this machine has what musai needs (git, ssh-keygen and the rest), whether the workspace is sound, what its trust amounts to (who is listed with which roles, and who can reach the keys that sign), and the exit codes musai uses; it needs no repository, since a plain folder works as well as one. Reach for it when a call is refused for a missing tool or a broken workspace. Returns one row per check, each saying what to do where it fails.",
  cli: {
    verb: "doctor",
    positional: [],
    flags: [],
    describe: "report what this machine has and what a receiver would need to re-run it",
  },
  renderText: renderDoctorText,
  exitCode: (output) =>
    output.local.some((check) => !check.ok && WORKSPACE_ROWS.has(check.name)) ? exitCodeForClass("workspace") : 0,
  async handler(_input, context) {
    let opened: Workspace;
    try {
      opened = await openWorkspace(context);
    } catch (error) {
      if (!(error instanceof TrustFileError)) {
        throw error;
      }
      const trust = await trustFileChecks(join(context.workspace, MUSAI_DIR), error);
      return {
        requirements: [],
        local: [...trust, ...(await machineChecks())],
        policy: null,
        trust: null,
        exitCodes: exitCodeTable(),
      };
    }
    const folder = context.checkout ?? context.workspace;
    const [requirements, local, trust, hooks] = await Promise.all([
      enumerateRequirements(opened),
      localChecks(opened),
      trustSummary(opened),
      claudeCodeHere(folder).then((here) => (here ? [claudeHooksCheck(folder)] : [])),
    ]);
    const stale = otherBuilds(opened.index, (id) => opened.read(id), (await context.core?.shipped?.()) ?? []);
    const builds: LocalCheck = {
      name: "shipped modules",
      ok: stale.length === 0,
      detail:
        stale.length === 0
          ? "every module this musai ships is held here as its build, or not held"
          : `${stale.join(", ")} here ${stale.length === 1 ? "is" : "are"} another build than this musai ships, run as that build or not at all: musai init installs this build's`,
    };
    return {
      requirements,
      local: [...local, builds, ...(await Promise.all(hooks))],
      policy: opened.policy,
      trust,
      exitCodes: exitCodeTable(),
    };
  },
};
