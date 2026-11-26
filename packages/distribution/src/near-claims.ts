import { renderedTextOf } from "@musai/records";
import { CHECK_CLAIM_TYPE, type ClaimLookup, elsewhereAt, type Family, familyIn, shortIdOf } from "./claim-ref.js";

/** Pure: a sentence as a lookup compares it: lower case, no backticks or quotes around it, one
 * space between words, and no trailing punctuation. */
export function normalisedSentence(text: string): string {
  return text
    .replaceAll("`", "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, "")
    .replace(/[\s.!?;:,]+$/, "")
    .trim();
}

/** How short a sentence may be and still be looked for inside another. */
const CONTAINED_FLOOR = 12;

/** How many near claims a miss offers. */
const OFFERED = 5;

/** Words a question or a restatement wraps a sentence in, saying nothing about what it claims. */
const FRAMING = new Set(
  "a an and are as at be by did do does for has have in is it its of on or still that the this to true was were yet".split(
    " ",
  ),
);

/** How much two sentences' words must share, over all the words either holds, to be offered. */
const SHARED_FLOOR = 0.6;

/** Pure: the words a sentence claims with, lower case, less the words a question frames it in. */
export function claimWords(text: string): Set<string> {
  const words = normalisedSentence(text).match(/[\p{L}\p{N}][\p{L}\p{N}./_-]*[\p{L}\p{N}]|[\p{L}\p{N}]/gu) ?? [];
  return new Set(words.filter((word) => !FRAMING.has(word)));
}

/** Pure: how near two sentences' words are, 1 where the claim's words all stand in the question
 * asked, else the share of all their words both hold. */
function sharedWords(asked: ReadonlySet<string>, claimed: ReadonlySet<string>): number {
  const both = [...claimed].filter((word) => asked.has(word)).length;
  if (claimed.size >= 2 && both === claimed.size) {
    return 1;
  }
  const either = new Set([...asked, ...claimed]).size;
  return either === 0 ? 0 : both / either;
}

/** A claim a sentence did not name exactly, offered in its place, with where it stands when that
 * is not the caller's repository or folder. */
export interface NearClaim {
  readonly slot: string;
  readonly short: string;
  readonly statement: string;
  readonly elsewhere?: string;
}

function sentencesOf(index: ClaimLookup): { readonly slot: string; readonly statement: string }[] {
  return index.claimSlotsOfType(CHECK_CLAIM_TYPE).flatMap((slot) => {
    const held = index.claimAtSlot(slot)?.record;
    return held?.kind === "claim" ? [{ slot, statement: renderedTextOf(held.rendering) }] : [];
  });
}

/** The claims, over one place by `names`, whose sentence is `named`'s followed by " on <target>",
 * each with its target as spelled; a family a model names by the sentence it was made from. */
export function sentenceFamily(index: ClaimLookup, named: string, names: readonly string[]): Family {
  const prefix = `${normalisedSentence(named)} on `;
  if (prefix.length <= " on ".length) {
    return { members: [] };
  }
  const members = sentencesOf(index).flatMap(({ slot, statement }) => {
    const normal = normalisedSentence(statement);
    if (!normal.startsWith(prefix)) {
      return [];
    }
    const at = statement.toLowerCase().lastIndexOf(" on ");
    const target = statement.slice(at + " on ".length).replace(/[\s.!?;:,]+$/, "");
    return target === "" ? [] : [{ slot, target }];
  });
  return familyIn(index, named, members, names);
}

/** The claims a sentence names nearly: equal once normalised, holding it or held by it, or sharing
 * most of its words; the caller's repository's, by `names`, where any is, else any place's. */
export function nearClaims(index: ClaimLookup, named: string, names: readonly string[]): NearClaim[] {
  const asked = normalisedSentence(named);
  if (asked === "") {
    return [];
  }
  const askedWords = claimWords(named);
  const equal: NearClaim[] = [];
  const contained: NearClaim[] = [];
  const sharing: { readonly near: NearClaim; readonly shared: number }[] = [];
  for (const { slot, statement } of sentencesOf(index)) {
    const normal = normalisedSentence(statement);
    const elsewhere = elsewhereAt(index, slot, names);
    const near = { slot, short: shortIdOf(slot), statement, ...(elsewhere === undefined ? {} : { elsewhere }) };
    const shared = sharedWords(askedWords, claimWords(statement));
    if (normal === asked) {
      equal.push(near);
    } else if (
      (asked.length >= CONTAINED_FLOOR && normal.includes(asked)) ||
      (normal.length >= CONTAINED_FLOOR && asked.includes(normal))
    ) {
      contained.push(near);
    } else if (shared >= SHARED_FLOOR) {
      sharing.push({ near, shared });
    }
  }
  sharing.sort((a, b) => b.shared - a.shared);
  const near = [...equal, ...contained, ...sharing.map(({ near: offered }) => offered)];
  const here = near.filter(({ elsewhere }) => elsewhere === undefined);
  return (here.length > 0 ? here : near).slice(0, OFFERED);
}
