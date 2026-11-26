import { recordId } from "../canonical/canonicalize.js";
import type { Slot } from "../conditions/slot.js";
import { KernelError } from "../reason/error.js";
import { REPOSITORY_CONDITION, repositoryNamedBy } from "./repository.js";

/** A claim type as a module declares it: data, since no function crosses a module's boundary. */
export interface ClaimTypeDeclaration {
  readonly type: string;
  readonly identityDimensions: readonly string[];
  /** The JSON Schema of the type's `canonical` payload; absent leaves the payload unchecked. */
  readonly canonical?: unknown;
}

/** The claim types one call validates against: what the caller knows, not what is loaded. */
export type ClaimTypes = ReadonlyMap<string, ClaimTypeDeclaration>;

/** Why a declaration names the dimension the kernel adds to the slot of every claim standing in a
 * repository, which the call it is minted from names and no pack does, or `undefined`. */
export function kernelDimensionDeclared(declaration: ClaimTypeDeclaration): string | undefined {
  return declaration.identityDimensions.includes(REPOSITORY_CONDITION)
    ? `refusing to register ${declaration.type}: it declares ${REPOSITORY_CONDITION} as an identity dimension, and the kernel adds the repository a claim stands in to its slot itself, from the call that mints it`
    : undefined;
}

/** Refuses a second declaration of one type id, which would shadow another pack's, a type with no
 * identity dimensions, on which every record would collide, and one declaring the kernel's own. */
export function claimTypesFrom(declarations: readonly ClaimTypeDeclaration[]): ClaimTypes {
  const types = new Map<string, ClaimTypeDeclaration>();
  for (const declaration of declarations) {
    if (types.has(declaration.type)) {
      throw new KernelError({
        reason: "declaration-conflict",
        detail: `claim type already registered: ${declaration.type}`,
        about: [declaration.type],
      });
    }
    const declaresKernels = kernelDimensionDeclared(declaration);
    if (declaresKernels !== undefined) {
      throw new KernelError({ reason: "declaration-conflict", detail: declaresKernels, about: [declaration.type] });
    }
    if (declaration.identityDimensions.length === 0) {
      throw new RangeError(`claim type declares no identity dimensions: ${declaration.type}`);
    }
    types.set(declaration.type, declaration);
  }
  return types;
}

export const NO_CLAIM_TYPES: ClaimTypes = new Map<string, ClaimTypeDeclaration>();

/** A claim's slot, digested from its declared identity dimensions and the repository it stands
 * in, which no type may declare: one claim in two repositories is two claims. */
export function slotFor(declaration: ClaimTypeDeclaration, conditions: Readonly<Record<string, unknown>>): Slot {
  const identity: Record<string, unknown> = {};
  for (const dimension of declaration.identityDimensions) {
    identity[dimension] = conditions[dimension] ?? null;
  }
  const repository = repositoryNamedBy(conditions);
  if (repository !== undefined) {
    identity[REPOSITORY_CONDITION] = repository;
  }
  return recordId({ claimType: declaration.type, identity }) as unknown as Slot;
}
