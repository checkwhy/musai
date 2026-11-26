import { type IsolationLevel, isPlainObject, READING_GRADES, type ReadingGrade, TrustFileError } from "@musai/records";

/** Unseeded on the trust branch, since an absent policy is the default one. */
export const POLICY_FILE = "policy.json";

/** The grades a floor may require; `declared` is no requirement at all. */
export const FLOOR_GRADES = ["hermetic", "traced", "tool"] as const;

export type FloorGrade = (typeof FLOOR_GRADES)[number];

export type Stance = "allow" | "refuse";

/** A floor a ref, or every ref a pattern matches, adds to the default; a field it leaves out adds
 * nothing. */
export interface RefFloor {
  readonly requires?: FloorGrade;
  readonly defended?: Stance;
}

/** What may happen in this workspace, as the trust branch's `policy.json` states it. */
export interface Policy {
  readonly "floor.requires": FloorGrade | null;
  readonly "floor.defended": Stance;
  /** By ref or ref pattern, each `*` standing for any run of characters. */
  readonly "floor.refs": Readonly<Record<string, RefFloor>>;
  readonly "inline.network": "refuse";
  readonly "modules.network": readonly string[];
  readonly "hosts.allow": Readonly<Record<string, readonly string[]>>;
}

export type PolicyKey = keyof Policy;

export const DEFAULT_POLICY: Policy = {
  "floor.requires": null,
  "floor.defended": "allow",
  "floor.refs": {},
  "inline.network": "refuse",
  "modules.network": [],
  "hosts.allow": {},
};

export const POLICY_KEYS = Object.keys(DEFAULT_POLICY).sort() as readonly PolicyKey[];

/** Prefixes a policy key where it shares the configuration's namespace with other names. */
export const POLICY_KEY_PREFIX = "policy.";

export function isPolicyKey(value: string): value is PolicyKey {
  return (POLICY_KEYS as readonly string[]).includes(value);
}

/** The policy key a prefixed name spells, `null` for a name outside the policy's namespace. */
export function policyKeyNamed(name: string): string | null {
  return name.startsWith(POLICY_KEY_PREFIX) ? name.slice(POLICY_KEY_PREFIX.length) : null;
}

function isNameList(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.every((entry) => typeof entry === "string" && entry.length > 0) &&
    new Set(value).size === value.length
  );
}

function isRefFloor(value: unknown): value is RefFloor {
  return (
    isPlainObject(value) &&
    Object.keys(value).length > 0 &&
    Object.entries(value).every(([field, entry]) =>
      field === "requires"
        ? (FLOOR_GRADES as readonly unknown[]).includes(entry)
        : field === "defended" && (entry === "allow" || entry === "refuse"),
    )
  );
}

/** Why `value` is no value of `key`, else null. */
function valueProblem(key: PolicyKey, value: unknown): string | null {
  switch (key) {
    case "floor.requires":
      return value === null || (FLOOR_GRADES as readonly unknown[]).includes(value)
        ? null
        : `${key} is one of ${FLOOR_GRADES.join(", ")}, or null for no requirement`;
    case "floor.defended":
      return value === "allow" || value === "refuse" ? null : `${key} is allow or refuse`;
    case "floor.refs":
      return isPlainObject(value) &&
        Object.entries(value).every(([ref, floor]) => ref.startsWith("refs/") && isRefFloor(floor))
        ? null
        : `${key} maps a ref under refs/, or a pattern of one, to its requires, its defended or both`;
    case "inline.network":
      return value === "refuse" ? null : `${key} is refuse: no inline probe reaches the network`;
    case "modules.network":
      return isNameList(value) ? null : `${key} is a list of module names, each once`;
    case "hosts.allow":
      return isPlainObject(value) && Object.values(value).every(isNameList)
        ? null
        : `${key} maps a module name to the hosts it may reach, each once`;
  }
}

/** Refuses a value its key cannot take, naming the key and what it takes. */
export function policyValue(key: string, value: unknown): unknown {
  if (!isPolicyKey(key)) {
    throw new RangeError(`${key} is no policy key; the policy keys are ${POLICY_KEYS.join(", ")}`);
  }
  const problem = valueProblem(key, value);
  if (problem !== null) {
    throw new RangeError(problem);
  }
  return value;
}

/** An absent file is the default policy; a key it leaves out keeps its default. */
export function parsePolicy(text: string | null, commit: string): Policy {
  if (text === null) {
    return DEFAULT_POLICY;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw TrustFileError.whole(POLICY_FILE, `${POLICY_FILE} at ${commit} does not parse as JSON`, error);
  }
  if (!isPlainObject(parsed)) {
    throw TrustFileError.whole(POLICY_FILE, `${POLICY_FILE} at ${commit} is not a JSON object`);
  }
  const policy: Record<string, unknown> = { ...DEFAULT_POLICY };
  for (const [key, value] of Object.entries(parsed)) {
    try {
      policy[key] = policyValue(key, value);
    } catch (error) {
      throw TrustFileError.whole(POLICY_FILE, `${POLICY_FILE} at ${commit}: ${(error as Error).message}`);
    }
  }
  return policy as unknown as Policy;
}

/** The text `policy.json` holds once `key` takes `value`, `undefined` removing it. */
export function editedPolicy(current: string | null, key: PolicyKey, value: unknown): string {
  const values = current === null ? {} : (JSON.parse(current) as Record<string, unknown>);
  const { [key]: _replaced, ...rest } = values;
  const next = value === undefined ? rest : { ...rest, [key]: value };
  const sorted = Object.fromEntries(Object.entries(next).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return `${JSON.stringify(sorted, null, 2)}\n`;
}

/** Weakest first, so a larger index is a stronger grade. */
const STRENGTH: readonly ReadingGrade[] = [...READING_GRADES].reverse();

function strength(grade: ReadingGrade | null): number {
  return grade === null ? 0 : STRENGTH.indexOf(grade);
}

/** A receipt's reads are graded by how its run was held: inside a container or a sandbox every
 * read was watched, anything else only declared. */
export function receiptGrade(isolationHeld: IsolationLevel | null): ReadingGrade {
  return isolationHeld === "container" || isolationHeld === "sandbox" ? "hermetic" : "declared";
}

/** What a receipt must be, and whether a defended one counts, to count at one ref. */
export interface Floor {
  readonly requires: FloorGrade | null;
  readonly defended: Stance;
}

function stronger(a: FloorGrade | null, b: FloorGrade | null): FloorGrade | null {
  return strength(a) >= strength(b) ? a : b;
}

function stricter(a: Stance, b: Stance): Stance {
  return a === "refuse" || b === "refuse" ? "refuse" : "allow";
}

function combinedFloor(a: RefFloor, b: RefFloor): RefFloor {
  const requires = stronger(a.requires ?? null, b.requires ?? null);
  const defended =
    a.defended === undefined ? b.defended : b.defended === undefined ? a.defended : stricter(a.defended, b.defended);
  return { ...(requires === null ? {} : { requires }), ...(defended === undefined ? {} : { defended }) };
}

/** The floor at `ref`: the default tightened by every entry whose pattern matches it, so an entry
 * only ever adds to the floor; `null` asks for the default alone. */
export function floorFor(policy: Policy, ref: string | null): Floor {
  let floor: RefFloor = {
    ...(policy["floor.requires"] === null ? {} : { requires: policy["floor.requires"] }),
    defended: policy["floor.defended"],
  };
  for (const [pattern, entry] of Object.entries(policy["floor.refs"])) {
    if (ref !== null && refMatches(pattern, ref)) {
      floor = combinedFloor(floor, entry);
    }
  }
  return { requires: floor.requires ?? null, defended: floor.defended ?? "allow" };
}

function refMatches(pattern: string, ref: string): boolean {
  const parts = pattern.split("*").map((part) => part.replace(/[\\^$.|?+()[\]{}]/g, "\\$&"));
  return new RegExp(`^${parts.join(".*")}$`, "s").test(ref);
}

export interface PolicyRefusal {
  readonly ok: false;
  readonly key: string;
  readonly reason: string;
}

export type PolicyVerdict = { readonly ok: true } | PolicyRefusal;

const ALLOWED: PolicyVerdict = { ok: true };

function refused(key: string, reason: string): PolicyRefusal {
  return { ok: false, key, reason: `${key}: ${reason}` };
}

/** What the kernel is about to do, with the facts about it the policy reads. */
export type PolicyAction =
  | {
      /** A receipt offered to be counted where it was not run, at the ref it would count on, or
       * `null` where it names none. */
      readonly kind: "floor";
      readonly ref: string | null;
      readonly receipt: string;
      readonly grade: ReadingGrade;
      readonly defended: boolean;
    }
  | {
      /** A request for bytes from the network, made for a module or for an inline probe. */
      readonly kind: "network";
      readonly module: string | null;
      readonly host: string;
    };

/** The key that set a floor's field to `value` at `ref`, and the floor named for a reader: the
 * default where it already holds the value, else the first entry in pattern order that sets it. */
function floorSetBy(
  policy: Policy,
  ref: string | null,
  field: "requires" | "defended",
  value: string,
): { readonly key: string; readonly by: string } {
  const at = ref === null ? "" : ` at ${ref}`;
  if (policy[`floor.${field}`] === value) {
    return { key: `floor.${field}`, by: `the floor${at}` };
  }
  const pattern = Object.keys(policy["floor.refs"])
    .sort()
    .find((candidate) => refMatches(candidate, ref!) && policy["floor.refs"][candidate]![field] === value)!;
  return { key: "floor.refs", by: `the floor${at}, as floor.refs[${JSON.stringify(pattern)}] sets it,` };
}

/** The one decision before every mint and every effect; no key varies with who acts. */
export function allow(policy: Policy, action: PolicyAction): PolicyVerdict {
  switch (action.kind) {
    case "floor": {
      const floor = floorFor(policy, action.ref);
      if (floor.requires !== null && strength(action.grade) < strength(floor.requires)) {
        const set = floorSetBy(policy, action.ref, "requires", floor.requires);
        return refused(
          set.key,
          `receipt ${action.receipt} was read ${action.grade}, and ${set.by} counts only ${floor.requires} or stronger`,
        );
      }
      if (action.defended && floor.defended === "refuse") {
        const set = floorSetBy(policy, action.ref, "defended", "refuse");
        return refused(
          set.key,
          `receipt ${action.receipt} holds only as an invariance claim defends it, and ${set.by} refuses a defended receipt`,
        );
      }
      return ALLOWED;
    }
    case "network": {
      if (action.module === null) {
        return refused(
          "inline.network",
          `an inline probe asks for ${action.host}, and no inline probe reaches the network`,
        );
      }
      if (!policy["modules.network"].includes(action.module)) {
        return refused(
          "modules.network",
          `module ${action.module} asks for ${action.host}, and the trust branch grants it no network`,
        );
      }
      const hosts = policy["hosts.allow"][action.module];
      if (hosts !== undefined && !hosts.includes(action.host)) {
        return refused("hosts.allow", `module ${action.module} may reach ${hosts.join(", ")}, never ${action.host}`);
      }
      return ALLOWED;
    }
  }
}
