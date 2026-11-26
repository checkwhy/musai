import { KernelError } from "../reason/error.js";
import {
  type AssignableSlotLayer,
  type CoreSlot,
  type SlotDeclaration,
  type SlotRegistry,
  validateSlotValue,
} from "./slot-contribution.js";

/** The layers a slot resolves through, in order; a later layer's assignment wins. */
export const LAYER_ORDER = ["pack-defaults", "project"] as const;

export type Layer = (typeof LAYER_ORDER)[number];

/** Each assignable layer's slot values; pack defaults come from the slot's own declaration. */
export interface SlotLayers {
  readonly project?: Readonly<Record<string, unknown>>;
}

export interface SlotResolution {
  readonly id: string;
  readonly value: unknown;
  readonly layer: Layer;
}

export class LayerRefusedError extends KernelError {
  constructor(message: string, slotId: string) {
    super({ reason: "workspace-incomplete", detail: message, about: [slotId] });
    this.name = "LayerRefusedError";
  }
}

const ASSIGNABLE_LAYER_ORDER: readonly AssignableSlotLayer[] = ["project"];

function layerAssignment(
  layers: SlotLayers,
  layer: AssignableSlotLayer,
  id: string,
): { readonly present: boolean; readonly value: unknown } {
  const map = layers[layer];
  if (map === undefined || !(id in map)) {
    return { present: false, value: undefined };
  }
  return { present: true, value: map[id] };
}

/** The last permitted layer to assign the slot wins, else its default. */
export function resolveSlot(id: string, registry: SlotRegistry, layers: SlotLayers): SlotResolution {
  const declaration: SlotDeclaration | undefined = registry.get(id);
  if (declaration === undefined) {
    throw new LayerRefusedError(`refusing to resolve ${id}: no installed module declares this slot`, id);
  }

  let winner: { readonly value: unknown; readonly layer: Layer } | undefined;
  if (declaration.hasDefault) {
    winner = { value: declaration.default, layer: "pack-defaults" };
  }

  for (const layer of ASSIGNABLE_LAYER_ORDER) {
    const assignment = layerAssignment(layers, layer, id);
    if (!assignment.present) {
      continue;
    }
    if (!declaration.layers.includes(layer)) {
      throw new LayerRefusedError(
        `refusing to assign ${id} at the ${layer} layer: this slot may only be assigned by ${declaration.layers.length > 0 ? declaration.layers.join(", ") : "no layer"}`,
        id,
      );
    }
    winner = { value: assignment.value, layer };
  }

  if (winner === undefined) {
    throw new LayerRefusedError(`refusing to resolve ${id}: it has no default and nothing assigned it`, id);
  }

  try {
    validateSlotValue(declaration, winner.value);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new LayerRefusedError(`refusing ${id} at the ${winner.layer} layer: ${reason}`, id);
  }

  return { id, value: winner.value, layer: winner.layer };
}

/** Resolves one of the core's slots by the id the registry's core gives it, refusing by name where
 * no core was declared or its slot is not installed. */
export function resolveCoreSlot(slot: CoreSlot, registry: SlotRegistry, layers: SlotLayers): SlotResolution {
  const { core } = registry;
  if (core === undefined) {
    throw new LayerRefusedError(
      `refusing to resolve the ${slot} slot: this distribution declares no core module`,
      slot,
    );
  }
  const id = core.slots[slot];
  if (!registry.has(id)) {
    throw new LayerRefusedError(
      `refusing to resolve ${id}: no installed module declares it; install the core module ${core.module}, which does`,
      id,
    );
  }
  return resolveSlot(id, registry, layers);
}
