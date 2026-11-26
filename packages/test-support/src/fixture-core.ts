import type {
  ClaimTypeDeclaration,
  Clock,
  ContributionEntry,
  CoreDeclaration,
  CoreSlot,
  SlotRegistry,
} from "@musai/records";
import { versionString } from "@musai/records";
import { installModuleRecord } from "./module-fixtures.js";

/** The fixture core's base type, spelled as musai's is, so a kernel test's claim ids read as one
 * written under musai would. */
export const TRIPLE_CLAIM_TYPE = "triple@1";

export const TRIPLE_DECLARATION: ClaimTypeDeclaration = {
  type: TRIPLE_CLAIM_TYPE,
  identityDimensions: ["subject", "predicate", "object"],
};

/** A second distribution's core under ids musai's own never uses, so a suite passing under it shows
 * the kernel reads the declaration and assumes no id. */
export const FIXTURE_CORE: CoreDeclaration = {
  module: "fixture.core",
  slots: {
    packIrreversible: "fixture.core/packs-may-act-irreversibly",
    isolationPolicy: "fixture.core/when-isolation-fails",
    invocationLimits: "fixture.core/host-bounds",
    resolutionAge: "fixture.core/resolution-reuse-ms",
    needConcurrency: "fixture.core/needs-at-once",
  },
  declarativeRule: "fixture.core/interpreted",
  claimTypes: [TRIPLE_DECLARATION],
};

const CONTRACTS: Readonly<Record<CoreSlot, { schema: unknown; layers: readonly string[]; default: unknown }>> = {
  packIrreversible: { schema: { type: "boolean" }, layers: ["project"], default: false },
  isolationPolicy: {
    schema: { type: "string", enum: ["refuse", "ask", "degrade"] },
    layers: ["project"],
    default: "refuse",
  },
  invocationLimits: {
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["timeLimitMs", "memoryLimitMb"],
      properties: { timeLimitMs: { type: "integer", minimum: 1 }, memoryLimitMb: { type: "integer", minimum: 1 } },
    },
    layers: ["project"],
    default: { timeLimitMs: 2000, memoryLimitMb: 64 },
  },
  resolutionAge: { schema: { type: "integer", minimum: 0 }, layers: ["project"], default: 0 },
  needConcurrency: { schema: { type: "integer", minimum: 1 }, layers: ["project"], default: 1 },
};

/** The core's slot declarations in id order, as a manifest holds them, each default replaced where
 * `defaults` names its slot. */
export function fixtureCoreSlots(
  slots: readonly CoreSlot[] = Object.keys(CONTRACTS) as CoreSlot[],
  defaults: Partial<Readonly<Record<CoreSlot, unknown>>> = {},
): ContributionEntry[] {
  const sorted = [...slots].sort((a, b) => (FIXTURE_CORE.slots[a] < FIXTURE_CORE.slots[b] ? -1 : 1));
  return sorted.map((slot) => ({
    kind: "slot",
    id: FIXTURE_CORE.slots[slot],
    version: versionString("1"),
    input: {
      layers: [...CONTRACTS[slot].layers],
      hasDefault: true,
      default: Object.hasOwn(defaults, slot) ? defaults[slot] : CONTRACTS[slot].default,
    },
    output: CONTRACTS[slot].schema,
    documentation: `the fixture core's ${slot} slot`,
  }));
}

/** Every slot of the core as a registry read under it, for a caller with no fold to read. */
export function fixtureCoreRegistry(defaults: Partial<Readonly<Record<CoreSlot, unknown>>> = {}): SlotRegistry {
  const declarations = fixtureCoreSlots(undefined, defaults).map((entry) => {
    const input = entry.input as { layers: "project"[]; default: unknown };
    const declaration = {
      id: entry.id,
      schema: entry.output,
      hasDefault: true,
      default: input.default,
      documentation: entry.documentation,
      layers: input.layers,
    };
    return [entry.id, declaration] as const;
  });
  return Object.assign(new Map(declarations), { core: FIXTURE_CORE });
}

/** Seeds the fixture core as a data-only module, as a second distribution installs its own. */
export async function installFixtureCore(
  workspace: string,
  scope: string,
  now: Clock,
  slots?: readonly CoreSlot[],
): Promise<void> {
  await installModuleRecord(workspace, scope, FIXTURE_CORE.module, fixtureCoreSlots(slots), now);
}
