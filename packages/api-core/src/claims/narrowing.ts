import type { ResourceDescriptor } from "@musai/records";
import { inputCoversPath, probeSubject } from "@musai/run";

/** The input subjects a recipe's substrates read, in declared order. */
export function inputSubjectsOf(substrates: readonly ResourceDescriptor[]): string[] {
  return substrates.flatMap((descriptor) => {
    const subject = probeSubject(descriptor);
    return subject === undefined ? [] : [subject];
  });
}

/** Whether freshness leaves the whole tree out of a recipe: only where a person adopted every
 * input it reads, since inputs add to the tree and never replace it until then. */
export function dropsTree(
  substrates: readonly ResourceDescriptor[],
  adopted: ReadonlySet<string> | undefined,
): boolean {
  const inputs = inputSubjectsOf(substrates);
  return adopted !== undefined && inputs.length > 0 && inputs.every((subject) => adopted.has(subject));
}

/** The files of the tree a trace saw read that none of `subjects` covers, in the order given. */
export function readsOutside(subjects: readonly string[], read: readonly string[]): string[] {
  return read.filter((path) => !subjects.some((subject) => inputCoversPath(subject, path)));
}
