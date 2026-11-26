import { privatePathsAt, repositoryOf, type Workspace } from "@musai/api-core";
import { type ClaimRecord, REPOSITORY_CONDITION, type RunRecipe } from "@musai/records";
import { localTags, namesProbe, printable, readsImage } from "@musai/run";
import { DECLARATIVE_RULE } from "./core.js";
import { imagesNamed } from "./ops/check.js";

/** The recipe a check claim's own command runs, `undefined` for a claim a rule judges. */
function checkRecipeOf(claim: ClaimRecord): RunRecipe | undefined {
  const declared = claim.conditions[DECLARATIVE_RULE];
  if (typeof declared !== "string") {
    return undefined;
  }
  const { recipes } = JSON.parse(declared) as { recipes: { name: string; recipe: RunRecipe }[] };
  return recipes.find(({ name }) => name === "check")?.recipe;
}

/** The image inputs a recipe reads, as each was spelled. */
function imageInputsOf(recipe: RunRecipe): string[] {
  return recipe.substrates.flatMap((descriptor) =>
    namesProbe(descriptor) && readsImage(descriptor) && descriptor.name !== undefined ? [descriptor.name] : [],
  );
}

/** Says which image the claim's command runs by a tag it reads no input for, where the claim stands
 * in the caller's own folder, whose script can be read. */
export async function blindImageLines(opened: Workspace, claim: ClaimRecord): Promise<string[]> {
  const recipe = checkRecipeOf(claim);
  if (recipe === undefined) {
    return [];
  }
  const { top, subject } = await repositoryOf(opened, "refusing to read").catch(() => ({
    top: undefined,
    subject: undefined,
  }));
  if (top === undefined || claim.conditions[REPOSITORY_CONDITION] !== subject) {
    return [];
  }
  const images = await imagesNamed(top, recipe.command, imageInputsOf(recipe), await privatePathsAt(opened, subject));
  return images.flatMap(({ reference, from, input }) =>
    input === undefined
      ? []
      : [
          `this claim cannot see its image: ${printable(from)} runs ${printable(reference)} by its tag and the claim reads no input for it, so a move of the tag leaves it as it is; checking it again, with the same sentence and command, adds the input`,
        ],
  );
}

/** A tag's parts where it reads as a version, `1.2.3` or `v1.2`, else `undefined`. */
function versionOf(tag: string): number[] | undefined {
  return /^v?\d+(\.\d+)*$/.test(tag) ? tag.replace(/^v/, "").split(".").map(Number) : undefined;
}

function sortsAfter(a: readonly number[], b: readonly number[]): boolean {
  for (let at = 0; at < Math.max(a.length, b.length); at += 1) {
    const difference = (a[at] ?? 0) - (b[at] ?? 0);
    if (difference !== 0) {
      return difference > 0;
    }
  }
  return false;
}

/** Says, per repository the claims read an image of by a version tag, which tags the local engine
 * holds that sort after every one they cover; read from the engine's own list, nothing fetched. */
export async function newerTagLines(claims: readonly ClaimRecord[]): Promise<string[]> {
  const covered = new Map<string, string[]>();
  for (const claim of claims) {
    const recipe = checkRecipeOf(claim);
    for (const spec of recipe === undefined ? [] : imageInputsOf(recipe)) {
      const reference = spec.slice("image:".length);
      const colon = reference.lastIndexOf(":");
      if (colon > reference.lastIndexOf("/")) {
        const name = reference.slice(0, colon);
        covered.set(name, [...(covered.get(name) ?? []), reference.slice(colon + 1)]);
      }
    }
  }
  const lines: string[] = [];
  for (const [name, tags] of covered) {
    const versions = tags.flatMap((tag) => {
      const version = versionOf(tag);
      return version === undefined ? [] : [version];
    });
    if (versions.length === 0) {
      continue;
    }
    const top = versions.reduce((best, version) => (sortsAfter(version, best) ? version : best));
    const newer = (await localTags(name)).filter((tag) => {
      const version = versionOf(tag);
      return version !== undefined && !tags.includes(tag) && sortsAfter(version, top);
    });
    if (newer.length > 0) {
      lines.push(
        `this container engine also holds ${newer.map((tag) => printable(`${name}:${tag}`)).join(", ")}, newer than any tag of ${printable(name)} this answer covers; it says nothing of ${newer.length === 1 ? "that one" : "those"}: check them as targets to know`,
      );
    }
  }
  return lines;
}
