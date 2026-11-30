import { isPlainObject, TrustFileError } from "@musai/records";
import type { WorkspaceConfig } from "@musai/store";

export const GATES_CONFIG_KEY = "gates";

/** What a gate does with what does not hold: stop the work, say it and go on, or skip it. */
export type GateMode = "block" | "warn" | "off";

const MODES: readonly GateMode[] = ["block", "warn", "off"];

/** Each gate's mode as the configuration sets it; one it leaves out takes its default. */
export type Gates = Readonly<Record<string, GateMode>>;

/** `stop` is the Stop hook, `stop.<family>` one family of sentence it checks, `status` its exit. */
const GATE_NAME = /^(?:stop(?:\.[\w-]+)?|status)$/;

function refuse(detail: string, commit: string): never {
  throw TrustFileError.atKey(GATES_CONFIG_KEY, `refusing to read ${GATES_CONFIG_KEY} at ${commit}: ${detail}`);
}

export function gatesFromConfig(config: WorkspaceConfig): Gates {
  const declared = config.values[GATES_CONFIG_KEY];
  if (declared === undefined) {
    return {};
  }
  if (!isPlainObject(declared)) {
    return refuse("expected an object of gate names to block, warn or off", config.commit);
  }
  const gates: Record<string, GateMode> = {};
  for (const [name, mode] of Object.entries(declared)) {
    if (!GATE_NAME.test(name)) {
      return refuse(`${name} is no gate; the gates are stop, stop.<family> and status`, config.commit);
    }
    if (!MODES.includes(mode as GateMode) || (name === "status" && mode === "off")) {
      return refuse(
        `${name} is block or warn${name === "status" ? "" : " or off"}, not ${String(mode)}`,
        config.commit,
      );
    }
    gates[name] = mode as GateMode;
  }
  return gates;
}

/** A gate's mode where nothing sets it: the Stop hook warns until a person asks it to block. */
const DEFAULTS: Readonly<Record<string, GateMode>> = { stop: "warn", status: "block" };

/** A family's mode, else the whole gate's, else the gate's default. */
export function gateMode(gates: Gates, gate: string, family?: string): GateMode {
  return (family === undefined ? undefined : gates[`${gate}.${family}`]) ?? gates[gate] ?? DEFAULTS[gate] ?? "block";
}

/** Every gate the configuration sets to warn or off, as `name mode`, for a reader to see. */
export function loosenedGates(gates: Gates): string[] {
  return Object.entries(gates)
    .filter(([, mode]) => mode !== "block")
    .map(([name, mode]) => `${name} ${mode}`)
    .sort();
}
