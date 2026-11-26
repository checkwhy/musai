import { type AdoptionRecord, CURRENT_SCHEMA_VERSIONS, type RecordId, type Subject } from "@musai/records";
import { describe, expect, test } from "vitest";
import type { StandingAdoption } from "../src/adoptions.js";
import { withdrawal } from "../src/ops/narrow.js";

const claimA = `sha256:${"a".repeat(64)}` as RecordId;
const claimB = `sha256:${"b".repeat(64)}` as RecordId;

function adoption(id: string, subjects: string): StandingAdoption {
  const record: AdoptionRecord = {
    kind: "adoption",
    schemaVersion: CURRENT_SCHEMA_VERSIONS.adoption,
    claims: [
      { claim: claimA, subjects: [`file:${subjects}-a` as Subject], trace: `sha256:${"c".repeat(64)}` as RecordId },
      { claim: claimB, subjects: [`file:${subjects}-b` as Subject], trace: `sha256:${"c".repeat(64)}` as RecordId },
    ],
    supersedes: [],
  };
  return { id: `sha256:${id.repeat(64)}` as RecordId, record };
}

describe("withdrawing a claim from a fork of live adoptions", () => {
  test("keeps each other claim's entry from the adoption it stands on, the lower id, whichever is listed first", () => {
    const lower = adoption("1", "lower");
    const higher = adoption("9", "higher");
    for (const live of [
      [lower, higher],
      [higher, lower],
    ]) {
      const { supersedes, kept } = withdrawal(live, new Set([claimA]));
      expect(supersedes).toEqual([lower.id, higher.id]);
      expect(kept).toEqual([lower.record.claims[1]]);
    }
  });
});
