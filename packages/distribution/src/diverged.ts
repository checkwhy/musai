import { checkReceiptsOf, type Workspace } from "@musai/api-core";
import type { IndexedClaim, IndexedReceipt } from "@musai/fold";
import { type ClaimRecord, type PerformedRunRecord, performedRun, recipeReadKey } from "@musai/records";
import { namesTree } from "@musai/run";
import { measureTreeOnce } from "./claim.js";
import { DECLARATIVE_RULE } from "./core.js";

/** Another session's latest receipt of a claim's check, over other bytes than the caller's tree. */
export interface DivergedReceipt {
  readonly session: string;
  readonly run: string;
  /** The verdict an evaluation read off the run, `null` where none here judged it. */
  readonly label: "holds" | "fails" | "open" | null;
  readonly exitCode: number;
  readonly startedAt: string | null;
  readonly commit: string | null;
  readonly clean: boolean | null;
}

export const DIVERGED_SCHEMA = {
  type: "array",
  minItems: 1,
  items: {
    type: "object",
    additionalProperties: false,
    required: ["session", "run", "label", "exitCode", "startedAt", "commit", "clean"],
    properties: {
      session: { type: "string" },
      run: { type: "string" },
      label: { enum: ["holds", "fails", "open", null] },
      exitCode: { type: "integer" },
      startedAt: { type: ["string", "null"] },
      commit: { type: ["string", "null"] },
      clean: { type: ["boolean", "null"] },
    },
  },
} as const;

const LABELS: ReadonlySet<string> = new Set(["holds", "fails", "open"]);

/** Whether a working tree the run read measures here other than it recorded; a tree this machine
 * cannot measure says nothing either way. */
async function readOtherBytes(opened: Workspace, run: PerformedRunRecord): Promise<boolean> {
  for (const [position, declared] of run.recipe.substrates.entries()) {
    if (!namesTree(declared)) {
      continue;
    }
    const recorded = run.observation.resolved[position]?.digest?.gitTree;
    const measured = await measureTreeOnce(opened, declared);
    if (recorded !== undefined && measured !== undefined && recorded !== measured) {
      return true;
    }
  }
  return false;
}

function labelIn(output: string): DivergedReceipt["label"] {
  try {
    const label = (JSON.parse(output) as { readonly label?: unknown }).label;
    return typeof label === "string" && LABELS.has(label) ? (label as DivergedReceipt["label"]) : null;
  } catch {
    return null;
  }
}

/** The label the latest evaluation consuming `run` as its recipe's receipt read off it. */
function evaluatedLabel(opened: Workspace, receipt: IndexedReceipt): DivergedReceipt["label"] {
  const hex = receipt.recordId.slice("sha256:".length);
  const readers = opened.index
    .readersOf(recipeReadKey(receipt.recipeId))
    .filter(({ consumed }) => consumed["sha256"] === hex);
  for (const { reader } of readers.reverse()) {
    const evaluation = opened.read(reader) as { readonly observation?: { readonly output?: unknown } };
    const output = evaluation.observation?.output;
    const label = typeof output === "string" ? labelIn(output) : null;
    if (label !== null) {
      return label;
    }
  }
  return null;
}

/** Each other session's latest receipt of the claim's check whose working tree measures other than
 * the caller's does now: testimony about that session's tree, never evidence about this one. */
export async function divergedReceipts(opened: Workspace, indexed: IndexedClaim): Promise<DivergedReceipt[]> {
  const receipts = checkReceiptsOf(opened.index, DECLARATIVE_RULE, indexed.id, indexed.record as ClaimRecord);
  if (receipts.length === 0) {
    return [];
  }
  const minting = await opened.store.minting();
  const latest = new Map<string, IndexedReceipt>();
  for (const receipt of receipts) {
    const session = minting.get(receipt.recordId);
    if (session === undefined || session === opened.session) {
      continue;
    }
    const held = latest.get(session);
    if (held === undefined || (receipt.startedAt ?? "") > (held.startedAt ?? "")) {
      latest.set(session, receipt);
    }
  }
  const diverged: DivergedReceipt[] = [];
  for (const [session, receipt] of latest) {
    const run = performedRun(receipt.recordId, receipt.record);
    if (!(await readOtherBytes(opened, run))) {
      continue;
    }
    diverged.push({
      session,
      run: receipt.recordId,
      label: evaluatedLabel(opened, receipt),
      exitCode: run.observation.exitCode,
      startedAt: receipt.startedAt,
      commit: run.observation.checkout?.commit ?? null,
      clean: run.observation.checkout?.clean ?? null,
    });
  }
  return diverged.sort((a, b) => ((a.startedAt ?? "") < (b.startedAt ?? "") ? 1 : -1));
}

/** One line per diverged receipt, saying whose tree it read and what it answered there. */
export function divergedLines(diverged: readonly DivergedReceipt[], shortId: (id: string) => string): string[] {
  return diverged.map((receipt) => {
    const answered =
      receipt.label === null ? `exited ${receipt.exitCode}` : `${receipt.label} there (exit ${receipt.exitCode})`;
    const commit =
      receipt.commit === null
        ? ""
        : `, on commit ${receipt.commit.slice(0, 7)}${receipt.clean === false ? " with uncommitted changes" : ""}`;
    const when = receipt.startedAt === null ? "" : ` at ${receipt.startedAt}`;
    return `another tree: ${receipt.session} ran this check over other bytes of what it reads${when} and it ${answered}${commit}, run ${shortId(receipt.run)}; this verdict is this tree's, and the two merged are checked by neither`;
  });
}
