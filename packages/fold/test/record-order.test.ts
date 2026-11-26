import { describe, expect, test } from "vitest";
import { latestFirst, latestOf, type Ordered } from "../src/record-order.js";

function record(id: string, instant: string | null, supersedes: string[] = []): Ordered {
  return { id, instant, supersedes };
}

describe("the record order", () => {
  test("orders 5,000 receipts of one recipe, a chain among them, in well under a second", () => {
    const receipts = Array.from({ length: 5_000 }, (_, at) =>
      record(
        `sha256:${String(at).padStart(64, "0")}`,
        new Date(Date.UTC(2026, 0, 1) + (at % 997) * 1_000).toISOString(),
        at > 0 && at % 3 === 0 ? [`sha256:${String(at - 3).padStart(64, "0")}`] : [],
      ),
    );
    const started = performance.now();
    const ordered = latestFirst(receipts);
    const latest = latestOf(receipts);
    const took = performance.now() - started;

    expect(took).toBeLessThan(500);
    expect(ordered).toHaveLength(5_000);
    expect(latest).toBe(ordered[0]);
    const position = new Map(ordered.map((ordered, at) => [ordered.id, at]));
    for (const receipt of receipts) {
      for (const earlier of receipt.supersedes) {
        expect(position.get(receipt.id)!).toBeLessThan(position.get(earlier)!);
      }
    }
  });

  test("puts a record superseding another before it, whatever their instants", () => {
    const old = record("sha256:b", "2026-01-01T00:00:02.000Z");
    const replacing = record("sha256:a", "2026-01-01T00:00:01.000Z", ["sha256:b"]);
    const unrelated = record("sha256:c", "2026-01-01T00:00:03.000Z");

    expect(latestFirst([old, replacing, unrelated]).map(({ id }) => id)).toEqual(["sha256:c", "sha256:a", "sha256:b"]);
    expect(latestOf([old, replacing])).toBe(replacing);
  });

  test("puts a timed record before an untimed one, then the lower id among equals", () => {
    const records = [
      record("sha256:d", null),
      record("sha256:c", null),
      record("sha256:e", "2026-01-01T00:00:00.000Z"),
    ];

    expect(latestFirst(records).map(({ id }) => id)).toEqual(["sha256:e", "sha256:c", "sha256:d"]);
  });

  test("still orders every record of a supersedes cycle, which only forged ids can make", () => {
    const records = [
      record("sha256:a", "2026-01-01T00:00:00.000Z", ["sha256:b"]),
      record("sha256:b", "2026-01-01T00:00:01.000Z", ["sha256:a"]),
      record("sha256:c", null),
    ];

    expect(latestFirst(records).map(({ id }) => id)).toEqual(["sha256:c", "sha256:b", "sha256:a"]);
    expect(latestOf(records)?.id).toBe("sha256:c");
    expect(latestOf(records.slice(0, 2))?.id).toBe("sha256:b");
  });
});
