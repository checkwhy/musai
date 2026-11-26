import { KernelError } from "../reason/error.js";
import { SchemaCompiler } from "./schema-compiler.js";

/** Layers a declaration may permit; a slot's default is its own field, not a layer's assignment. */
export const ASSIGNABLE_SLOT_LAYERS = ["project"] as const;

export type AssignableSlotLayer = (typeof ASSIGNABLE_SLOT_LAYERS)[number];

export function isAssignableSlotLayer(value: unknown): value is AssignableSlotLayer {
  return typeof value === "string" && (ASSIGNABLE_SLOT_LAYERS as readonly string[]).includes(value);
}

/** A slot's contract, read from an installed module's manifest; the kernel declares no slot. */
export interface SlotDeclaration {
  readonly id: string;
  readonly schema: unknown;
  readonly hasDefault: boolean;
  readonly default: unknown;
  readonly documentation: string;
  readonly layers: readonly AssignableSlotLayer[];
}

/** Declared slots by id, with the core they were read under, which names the kernel's own. */
export interface SlotRegistry extends ReadonlyMap<string, SlotDeclaration> {
  readonly core?: SlotCore;
}

export class SlotRefusedError extends KernelError {
  constructor(message: string) {
    super({ reason: "invalid-input", detail: message });
    this.name = "SlotRefusedError";
  }
}

/** The slots the kernel reads, each by the id the distribution's core module declares it under. */
export interface CoreSlots {
  /** Project-only: a pack cannot grant itself irreversible effects. */
  readonly packIrreversible: string;
  readonly isolationPolicy: string;
  readonly invocationLimits: string;
  readonly resolutionAge: string;
  readonly needConcurrency: string;
}

export type CoreSlot = keyof CoreSlots;

/** The part of a distribution's core the slot layer reads: its module and its slots' ids. */
export interface SlotCore {
  readonly module: string;
  readonly slots: CoreSlots;
}

const schemas = new SchemaCompiler();

export function validateSlotValue(declaration: SlotDeclaration, value: unknown): void {
  const validate = schemas.compile(declaration.schema as Record<string, unknown> | boolean);
  if (!validate(value)) {
    throw new SlotRefusedError(
      `refusing ${declaration.id}: its value disagrees with its own schema: ${schemas.errorsText(validate.errors ?? [])}`,
    );
  }
}
