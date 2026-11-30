import { namesAmong, OperationError, tooWide, type Workspace } from "@musai/api-core";
import type { IndexDb } from "@musai/fold";
import { type ClaimRecord, type RecordId, RecordRefusedError, repositoryNamedBy } from "@musai/records";
import { commandLine } from "@musai/run";
import { DECLARATIVE_RULE } from "./core.js";

/** The programs a check claim's recipes declare, each command's own and the tools it names. */
export function checkProgramsOf(conditions: Readonly<Record<string, unknown>>): string[] {
  const declared = conditions[DECLARATIVE_RULE];
  if (typeof declared !== "string") {
    return [];
  }
  const { recipes } = JSON.parse(declared) as {
    recipes: { recipe: { command: string[]; tooling?: string[] } }[];
  };
  return recipes.flatMap(({ recipe }) => [recipe.command[0]!, ...(recipe.tooling ?? [])]);
}

/** The names a claim standing where `opened` stands may carry, among the claims it holds. */
export async function namesHere(opened: Workspace): Promise<readonly string[]> {
  const repository = await opened.repository();
  const named = opened.index
    .recordsOfKind("claim")
    .map(({ record }) => (record.kind === "claim" ? repositoryNamedBy(record.conditions) : undefined));
  return repository === null ? [] : namesAmong(repository, named);
}

/** The names of the repository or folder the call stands in, refusing a folder too wide to be one,
 * since the claims here are the check claims of the folder the call is run in. */
export async function standingNames(opened: Workspace, verb: string): Promise<readonly string[]> {
  if ((await opened.repository()) === null) {
    throw new OperationError({
      reason: "invalid-input",
      about: [opened.checkout],
      detail: `refusing to ${verb}: ${opened.checkout} is ${tooWide(opened.checkout)}, and the claims here are the check claims of the folder it is run in`,
    });
  }
  return namesHere(opened);
}

/** The check claims standing where the call stands, and how many stand over other repositories. */
export function checkClaimsHere(
  index: ClaimLookup,
  names: readonly string[],
): {
  readonly here: readonly { readonly slot: string; readonly id: RecordId; readonly record: ClaimRecord }[];
  readonly elsewhere: number;
} {
  const here: { slot: string; id: RecordId; record: ClaimRecord }[] = [];
  let elsewhere = 0;
  for (const slot of index.claimSlotsOfType(CHECK_CLAIM_TYPE)) {
    const claim = index.claimAtSlot(slot);
    if (claim?.record.kind !== "claim") {
      continue;
    }
    if (names.includes(repositoryNamedBy(claim.record.conditions) ?? "")) {
      here.push({ slot, id: claim.id, record: claim.record });
    } else {
      elsewhere += 1;
    }
  }
  return { here, elsewhere };
}

/** What naming a claim reads from the fold. */
export type ClaimLookup = Pick<
  IndexDb,
  | "claimAtSlot"
  | "contributorsAtSlot"
  | "recordById"
  | "claimsWithHexPrefix"
  | "claimSlotsRendering"
  | "claimSlotsOfType"
>;

/** The conditions a check over many targets writes on each target's claim: the sentence they
 * share, and the target substituted for `{target}` in its command and inputs. */
export const FAMILY_CONDITION = "family";
export const TARGET_CONDITION = "target";

/** One target's claim in a family. */
export interface FamilyMember {
  readonly slot: string;
  readonly target: string;
}

/** A family's members, all over one repository or folder, with that place where it is not the
 * caller's. */
export interface Family {
  readonly members: readonly FamilyMember[];
  readonly elsewhere?: string;
}

/** The claims checking `statement` over many targets, in one repository by `names`, by target. */
export function familyMembers(index: ClaimLookup, statement: string, names: readonly string[]): Family {
  const members = index.claimSlotsOfType(CHECK_CLAIM_TYPE).flatMap((slot) => {
    const held = index.claimAtSlot(slot)?.record;
    const conditions = held?.kind === "claim" ? held.conditions : {};
    const target = conditions[TARGET_CONDITION];
    return conditions[FAMILY_CONDITION] === statement && typeof target === "string" ? [{ slot, target }] : [];
  });
  return familyIn(index, statement, members, names);
}

/** The repository or folder the claim at `slot` stands in, where it is none of `names`. */
export function elsewhereAt(index: ClaimLookup, slot: string, names: readonly string[]): string | undefined {
  const repository = repositoryAt(index, slot);
  return repository === undefined || names.includes(repository) ? undefined : repository;
}

/** Where a claim stands in a sentence a reader is told, when it is not the caller's folder. */
export function elsewhereText(elsewhere: string): string {
  return `over ${elsewhere}, not the repository or folder this call stands in`;
}

function byTarget(members: readonly FamilyMember[]): FamilyMember[] {
  return [...members].sort((a, b) => (a.target < b.target ? -1 : a.target > b.target ? 1 : 0));
}

/** The members over the caller's repository, by `names`, else those over the one other place
 * holding any; a family spread over several other places is refused, naming each. */
export function familyIn(
  index: ClaimLookup,
  named: string,
  members: readonly FamilyMember[],
  names: readonly string[],
): Family {
  const places = new Map<string | undefined, FamilyMember[]>();
  for (const member of members) {
    const place = elsewhereAt(index, member.slot, names);
    places.set(place, [...(places.get(place) ?? []), member]);
  }
  const here = places.get(undefined);
  if (here !== undefined || places.size === 0) {
    return { members: byTarget(here ?? []) };
  }
  const described = [...places].map(
    ([place, over]) =>
      `${place}: ${byTarget(over)
        .map(({ slot, target }) => `${shortIdOf(slot)} on ${target}`)
        .join(", ")}`,
  );
  if (places.size > 1) {
    throw new OperationError({
      reason: "invalid-input",
      about: [named],
      detail: `${named} names a family in ${places.size} other repositories or folders and none in the one this call stands in: ${described.join("; ")}; run from a checkout of one, or name one claim by its short id`,
    });
  }
  const [[place, over]] = [...places];
  return { members: byTarget(over), elsewhere: place! };
}

/** The claim type `check` mints, whose sentence names it. */
export const CHECK_CLAIM_TYPE = "musai.core/check@1";

/** What closes a fork among claims of `type` at a slot, as `status`, a refused read and `doctor`
 * tell the author. */
export function forkRemedy(type: string): string {
  const mint = type === CHECK_CLAIM_TYPE ? "`check --replace` mints" : "`lab keep <claim>` mints from the one it names";
  return `a successor superseding them all, as ${mint}, closes the fork`;
}

/** How a person has a claim judged by a rule: the interpreter by a command, any other by name. */
export function checkSpelling(rule: string): string {
  return rule === DECLARATIVE_RULE
    ? 'check "<sentence>" -- <command>'
    : `check "<sentence>" ${commandLine(["--rule", rule])}`;
}

export const SHORT_ID_LENGTH = 12;

/** The slot's first hex digits, which `check` prints and `status` and `why` take back. */
export function shortIdOf(slot: string): string {
  return slot.slice("sha256:".length, "sha256:".length + SHORT_ID_LENGTH);
}

/** The `status` evaluating the check at `slot`. */
export function statusAdvice(slot: string): string {
  return `\`status ${shortIdOf(slot)}\``;
}

/** Shorter prefixes are more often a word than a label. */
const SHORT_ID_FLOOR = 8;

const HEX_NAME = /^(?:sha256:)?([0-9a-f]+)$/;

/** The hex digits a record id, or a short id of one, spells; `undefined` for anything else. */
export function shortIdHex(named: string): string | undefined {
  const hex = HEX_NAME.exec(named)?.[1];
  return hex !== undefined && hex.length >= SHORT_ID_FLOOR && hex.length <= 64 ? hex : undefined;
}

/** The hex digits `named` spells as a record id or a short id of one, refused for anything else. */
export function idPrefixOf(named: string, what: string): string {
  const hex = shortIdHex(named);
  if (hex === undefined) {
    throw new OperationError({
      reason: "invalid-input",
      about: [named],
      detail: `${named} names no ${what}: name it by its record id or eight or more of its hex digits`,
    });
  }
  return hex;
}

/** What resolving a prefix reads of the fold beside the records it matches. */
export type RefusalLookup = Pick<IndexDb, "refusedIdsWithHexPrefix" | "refusalFor">;

/** The one of `matches` the prefix `hex` names, `undefined` for none; a refused record counts as a
 * match, so one matching it alone is refused as a read of it is. */
export function onlyMatch<T extends { readonly id: string }>(
  index: RefusalLookup,
  named: string,
  hex: string,
  matches: readonly T[],
  what: string,
): T | undefined {
  const held = new Set(matches.map(({ id }) => id));
  // A cleared fold keeps no refusal naming a record it withholds, so a station learns of none.
  const refused = index.refusedIdsWithHexPrefix(hex).filter((id) => !held.has(id));
  const ids = [...held, ...refused];
  if (ids.length > 1) {
    throw new OperationError({
      reason: "invalid-input",
      about: [named],
      detail: `${named} names ${ids.length} ${what}s: ${ids.join(", ")}; name one by more of its id`,
    });
  }
  const [unreadable] = refused;
  if (unreadable !== undefined) {
    throw new RecordRefusedError(unreadable, index.refusalFor(unreadable)!.reason);
  }
  return matches[0];
}

/** The one of `matches` the prefix `hex` names, refused where it names none or several. */
export function heldMatch<T extends { readonly id: string }>(
  index: RefusalLookup,
  named: string,
  hex: string,
  matches: readonly T[],
  what: string,
): T {
  const match = onlyMatch(index, named, hex, matches, what);
  if (match === undefined) {
    throw new OperationError({
      reason: "no-such-record",
      about: [named],
      detail: `${named} names no ${what} this workspace holds`,
    });
  }
  return match;
}

function ambiguous(named: string, slots: readonly string[], what: string): OperationError {
  return new OperationError({
    reason: "invalid-input",
    about: [named],
    detail: `${named} names ${slots.length} claims as ${what}: ${slots.join(", ")}; name one by more of its slot`,
  });
}

function ambiguousAcrossRepositories(named: string, described: readonly string[]): OperationError {
  return new OperationError({
    reason: "invalid-input",
    about: [named],
    detail: `${named} names ${described.length} claims as a sentence, one per repository: ${described.join(", ")}; run from a checkout of one, or name it by its short id`,
  });
}

/** A fork names no claim as current, so each of its contributors names the slot by its own id. */
function liveAt(index: ClaimLookup, slot: string, id: string): boolean {
  return index.contributorsAtSlot(slot).some((contributor) => contributor.id === id);
}

function repositoryAt(index: ClaimLookup, slot: string): string | undefined {
  const held = index.claimAtSlot(slot)?.record;
  return held?.kind === "claim" ? repositoryNamedBy(held.conditions) : undefined;
}

/** Each slot's short id with the repository its claim is over, where they are not all over one. */
function overRepositories(index: ClaimLookup, slots: readonly string[]): readonly string[] | undefined {
  const repositories = slots.map((slot) => repositoryAt(index, slot) ?? "no repository");
  return new Set(repositories).size === 1
    ? undefined
    : slots.map((slot, at) => `${shortIdOf(slot)} over ${repositories[at]}`);
}

/** The slots of `slots` holding a claim over the first of `names`, the caller's repository's,
 * that any does. */
function claimsOver(index: ClaimLookup, slots: readonly string[], names: readonly string[]): readonly string[] {
  return (
    names.map((name) => slots.filter((slot) => repositoryAt(index, slot) === name)).find((over) => over.length > 0) ??
    []
  );
}

/** The slot a slot, a claim's record id, a prefix of either or a check's sentence names, over the
 * caller's repository, by `names`, where several check it; a name matching none is handed back. */
export function claimSlotNamed(index: ClaimLookup, named: string, names: readonly string[] = []): string {
  if (index.claimAtSlot(named) !== undefined) {
    return named;
  }
  const hex = HEX_NAME.exec(named)?.[1];
  if (hex?.length === 64) {
    const id = `sha256:${hex}` as RecordId;
    const held = index.recordById(id);
    // A superseded claim's id is handed back, so the caller's refusal names what replaced it.
    return held?.record.kind === "claim" && liveAt(index, held.record.slot, id) ? held.record.slot : named;
  }
  const every = index.claimSlotsRendering(CHECK_CLAIM_TYPE, named);
  const here = claimsOver(index, every, names);
  const sentences = here.length === 0 ? every : here;
  if (sentences.length > 1) {
    const described = overRepositories(index, sentences);
    throw described === undefined
      ? ambiguous(named, sentences, "a sentence")
      : ambiguousAcrossRepositories(named, described);
  }
  if (sentences.length === 1) {
    return sentences[0]!;
  }
  const { members, elsewhere } = familyMembers(index, named, names);
  if (members.length > 0) {
    const over = elsewhere === undefined ? "" : ` ${elsewhereText(elsewhere)}`;
    throw new OperationError({
      reason: "invalid-input",
      about: [named],
      detail: `${named} names a family of ${members.length} claims${over}, one per target: ${members.map(({ slot, target }) => `${shortIdOf(slot)} on ${target}`).join(", ")}; name one by its short id`,
    });
  }
  if (hex === undefined) {
    return named;
  }
  if (hex.length < SHORT_ID_FLOOR) {
    throw new OperationError({
      reason: "invalid-input",
      about: [named],
      detail: `${named} is too short to name a claim: a short id names at least eight hex characters of its slot or record id`,
    });
  }
  // A superseded claim's id names nothing, as its full id does; its slot still names the claim.
  const standing = index
    .claimsWithHexPrefix(hex)
    .filter((row) => row.slot.startsWith(`sha256:${hex}`) || liveAt(index, row.slot, row.id));
  const slots = [...new Set(standing.map((row) => row.slot))];
  if (slots.length > 1) {
    throw ambiguous(named, slots, "a prefix");
  }
  return slots[0] ?? named;
}
