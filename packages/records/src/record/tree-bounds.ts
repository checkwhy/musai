import { unprintableCode } from "./unprintable.js";

/** The most files a folder's tree may hold when it is measured. */
export const FOLDER_MAX_FILES = 10_000;

/** The most bytes a folder's files may hold together, counted once per path. */
export const FOLDER_MAX_BYTES = 100 * 1024 * 1024;

function holdsUnprintable(text: string): boolean {
  for (const character of text) {
    if (unprintableCode(character.codePointAt(0)!)) {
      return true;
    }
  }
  return false;
}

function unsafeTarget(target: string | null): string | null {
  if (target === null) {
    return "is not UTF-8";
  }
  if (target === "" || target.includes("\0") || holdsUnprintable(target)) {
    return "is empty or holds a control character";
  }
  if (target.startsWith("/") || target.includes("\\") || /^[A-Za-z]:/.test(target)) {
    return "is absolute";
  }
  return null;
}

/** Each of a tree's links, by path to its stored target (`null` where not UTF-8), that may lead
 * out of the tree once checked out, and why, under the rule every receiver applies. */
export function linksLeavingTree(
  links: ReadonlyMap<string, string | null>,
): { readonly link: string; readonly why: string }[] {
  return [...links]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .flatMap(([link, target]) => {
      const why = unsafeTarget(target) ?? leadsOut(link, target!, links);
      return why === null ? [] : [{ link, why }];
    });
}

/** Whether a relative target, resolved a segment at a time, climbs out or passes through a link,
 * whose own target a checkout would follow. */
function leadsOut(at: string, target: string, links: ReadonlyMap<string, unknown>): string | null {
  const stack = at.split("/").slice(0, -1);
  const segments = target.split("/");
  for (const [index, segment] of segments.entries()) {
    if (segment === "" || segment === ".") {
      continue;
    }
    if (segment === "..") {
      if (stack.length === 0) {
        return "leads out of the tree";
      }
      stack.pop();
      continue;
    }
    stack.push(segment);
    if (index < segments.length - 1 && links.has(stack.join("/"))) {
      return "passes through another link";
    }
  }
  return null;
}
