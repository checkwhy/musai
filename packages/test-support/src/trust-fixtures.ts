import { type Timestamp, timestamp } from "@musai/records";
import { type GitContext, writeMainFiles } from "@musai/store";
import { fixedClock, SCENARIO_INSTANT } from "./clock.js";

/** Writes the file flat at the repository root, as the initialiser seeds it. */
export async function writeTrustFile(ctx: GitContext, filename: string, content: string): Promise<void> {
  await writeMainFiles(ctx, { [filename]: content }, fixedClock(SCENARIO_INSTANT));
}

/** Distinct from rewriting it empty: a reader may need to tell the two apart. */
export async function removeTrustFile(ctx: GitContext, filename: string): Promise<void> {
  await writeMainFiles(ctx, { [filename]: null }, fixedClock(SCENARIO_INSTANT));
}

/** The first record `mint` gives, a minute apart within one day, whose id sorts on `side` of
 * `rival`'s, for a test that needs a hash order it cannot choose. */
export function mintedSorting<T extends { readonly id: string }>(
  side: "before" | "after",
  rival: { readonly id: string },
  mint: (at: Timestamp) => T,
): T {
  for (let minute = 0; minute < 24 * 60; minute += 1) {
    const at = new Date(Date.UTC(2026, 0, 10, 0, minute)).toISOString();
    const minted = mint(timestamp(at));
    if (side === "before" ? minted.id < rival.id : minted.id > rival.id) {
      return minted;
    }
  }
  throw new RangeError(`no record minted within the day sorts ${side} ${rival.id}`);
}
