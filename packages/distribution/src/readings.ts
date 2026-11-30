import { canonicalBytes, type PerformedRunRecord, type RecordId } from "@musai/records";
import { readingsOfResolved } from "@musai/run";

/** A value a run read from outside its tree, as a ref's commit, as RFC 8785 text. */
export interface CitedReading {
  readonly subject: string;
  readonly value: string;
}

/** The readings a run's read-set cites, in its order. */
export function readingsCited(run: PerformedRunRecord): CitedReading[] {
  const byId = new Map(
    readingsOfResolved(run.recipe.substrates, run.observation.resolved).map(({ id, reading }) => [id, reading]),
  );
  return run.observation.reads.flatMap(({ key }) => {
    const reading = byId.get(key as RecordId);
    return reading === undefined
      ? []
      : [{ subject: reading.subject, value: new TextDecoder().decode(canonicalBytes(reading.value)) }];
  });
}
