import { spawnSync } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OperationContext } from "@musai/api-core";
import {
  type ClaimRecord,
  type ClaimTypeDeclaration,
  CURRENT_SCHEMA_VERSIONS,
  claimTypesFrom,
  type EvidenceEdge,
  slotFor,
} from "@musai/records";
import { initWorkspace, Store } from "@musai/store";
import {
  allowedSignersLine,
  declareClaimTypes,
  fixedClock,
  placeWorkspaceKey,
  type TestKey,
  writeTrustFile,
} from "@musai/test-support";
import { MUSAI_CORE } from "../src/core.js";
import { vouchForModules } from "./vouch.js";

const CLAIM_DECLARATION: ClaimTypeDeclaration = { type: "musai.world-test/claim@1", identityDimensions: ["id"] };
const CLAIM_TYPES = claimTypesFrom([CLAIM_DECLARATION]);
export const PUBLISHER = "publisher@example.test";
export const SCOPE = "default";
export const now = fixedClock("2026-10-09T00:00:00.000Z");

export const opensshAvailable =
  spawnSync("ssh-keygen", ["-Y", "check-novalidate"], { stdio: "ignore" }).error === undefined;

export function slotOf(id: string): string {
  return slotFor(CLAIM_DECLARATION, { id });
}

export function claim(
  id: string,
  conditions: Record<string, string>,
  evidence: readonly EvidenceEdge[] = [],
  rendering = id,
): ClaimRecord {
  return {
    kind: "claim",
    supersedes: [],
    schemaVersion: CURRENT_SCHEMA_VERSIONS.claim,
    type: CLAIM_DECLARATION.type,
    about: [],
    slot: slotOf(id),
    conditions: { id, ...conditions },
    canonical: { statement: id },
    rendering,
    evidence: [...evidence],
    exclusiveGroup: null,
  };
}

/** One scope its author writes in, with `key` an owner beside the workspace's own key. */
export interface World {
  readonly workspace: string;
  readonly store: Store;
  readonly key: TestKey;
  readonly author: OperationContext;
}

/** A workspace `key` owns, at `at` or in a directory pushed onto `scratch`. */
export async function emptyWorld(key: TestKey, scratch: string[], at?: string): Promise<World> {
  const workspace = at ?? (await mkdtemp(join(tmpdir(), "musai-world-")));
  scratch.push(workspace);
  const { gitDir } = await initWorkspace(workspace, { now });
  const own = await placeWorkspaceKey(gitDir, now);
  await writeTrustFile({ gitDir }, "allowed-signers", `${allowedSignersLine(own)}${allowedSignersLine(key)}`);
  await writeTrustFile({ gitDir }, "roles", `${own.principal} owner any\n${key.principal} owner any\n`);
  const store = new Store({ ctx: { gitDir }, scope: SCOPE, now, claimTypes: CLAIM_TYPES });
  await declareClaimTypes(store, [CLAIM_DECLARATION]);
  await vouchForModules(store, key, now());
  const author: OperationContext = {
    core: MUSAI_CORE,
    workspace,
    scope: SCOPE,
    now,
    via: "tty",
    principalName: PUBLISHER,
  };
  return { workspace, store, key, author };
}
