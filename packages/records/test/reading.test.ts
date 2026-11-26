import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { canonicalBytes, recordId } from "../src/canonical/canonicalize.js";
import { NO_CLAIM_TYPES } from "../src/record/claim-types.js";
import { readEntryFor } from "../src/record/kinds/run.js";
import { referencesOf } from "../src/record/references.js";
import { CURRENT_SCHEMA_VERSIONS, validateRecord } from "../src/record/schema.js";
import { CLOCK_SUBJECT, inlineSubject, namedSubject, parseSubject, TREE_SUBJECT } from "../src/record/subject.js";

const OPTIONS = { unregisteredClaimTypes: "refuse", claimTypes: NO_CLAIM_TYPES } as const;

function reading(fields: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: "reading",
    schemaVersion: CURRENT_SCHEMA_VERSIONS.reading,
    subject: namedSubject("musai.demo", "image", ["python:3.12"], "manifest-digest"),
    value: `sha256:${"b".repeat(64)}`,
    ...fields,
  };
}

describe("a subject has one spelling per thing read", () => {
  it("spells a named kind's arguments in RFC 8785 form, whatever order they were given in", () => {
    expect(namedSubject("musai.demo", "pypi", { version: "2", name: "x" }, "latest")).toBe(
      'musai.demo/pypi({"name":"x","version":"2"})#latest',
    );
  });

  it("names an inline probe by the SHA-256 of its argv's canonical bytes, which sha256sum reproduces", () => {
    const hex = createHash("sha256").update('["uname","-r"]').digest("hex");
    expect(inlineSubject(["uname", "-r"], "musai.demo/line")).toBe(`inline:${hex}#musai.demo/line`);
  });

  it("reads back each of the three spellings it writes", () => {
    expect(parseSubject(namedSubject("musai.demo", "file", ["a#b(c)"], "lines"))).toEqual({
      ok: true,
      subject: { form: "named", module: "musai.demo", kind: "file", arguments: ["a#b(c)"], parser: "lines" },
    });
    expect(parseSubject(inlineSubject(["true"], "p"))).toMatchObject({ ok: true, subject: { form: "inline" } });
    expect(parseSubject(CLOCK_SUBJECT)).toEqual({
      ok: true,
      subject: { form: "kernel", name: "clock", parser: "instant" },
    });
    expect(parseSubject(TREE_SUBJECT)).toEqual({
      ok: true,
      subject: { form: "kernel", name: "tree", parser: "git-tree" },
    });
  });

  it("refuses a module whose name would read back as an inline or a kernel subject", () => {
    for (const module of ["musai:clock", "inline:abc"]) {
      expect(() => namedSubject(module, "k", [], "p"), module).toThrow(RangeError);
    }
  });

  it("refuses arguments spelled other than canonically, since a second spelling would be a second subject", () => {
    for (const subject of ['m/k({"b":1,"a":2})#p', "m/k([1.0])#p", "m/k([ 1])#p"]) {
      expect(parseSubject(subject), subject).toMatchObject({ ok: false });
    }
  });

  it("refuses a kernel subject the kernel does not read, a short inline hash and a subject naming no parser", () => {
    for (const subject of ["musai:wall#instant", `inline:${"a".repeat(63)}#p`, "m/k([])", "m/k([])#", "m k([])#p"]) {
      expect(parseSubject(subject), subject).toMatchObject({ ok: false });
    }
  });
});

describe("a reading is one value of one subject and nothing else", () => {
  it("validates to the record it was given, with no instant and no run in it", () => {
    const given = reading();
    expect(validateRecord(given, OPTIONS)).toEqual({ ok: true, record: given });
  });

  it("gives two machines reading one value of one subject the same id", () => {
    const here = validateRecord(reading(), OPTIONS);
    const there = validateRecord(JSON.parse(JSON.stringify(reading())), OPTIONS);
    expect(here.ok && there.ok && recordId(here.record) === recordId(there.record)).toBe(true);
  });

  it("drops a grade, a window, a comparator and a correction, so how and when it was read never splits one value into two ids", () => {
    const given = reading({
      grade: "hermetic",
      validUntil: "2026-01-02T00:00:00.000Z",
      comparator: "equal",
      supersedes: [recordId(reading({ value: null }))],
    });
    const result = validateRecord(given, OPTIONS);
    expect(result).toEqual({ ok: true, record: reading() });
    expect(result.ok && recordId(result.record)).toBe(recordId(reading()));
  });

  it("keeps a double in the value a number and a version a string, as RFC 8785 holds them", () => {
    const given = reading({ value: { share: 0.875, version: "2.10" } });
    const result = validateRecord(given, OPTIONS);
    expect(result).toEqual({ ok: true, record: given });
    expect(new TextDecoder().decode(canonicalBytes(given))).toContain('"value":{"share":0.875,"version":"2.10"}');
  });

  it("holds null for a subject read as absent, and refuses a reading carrying no value", () => {
    expect(validateRecord(reading({ value: null }), OPTIONS)).toMatchObject({ ok: true });
    const { value: _omitted, ...valueless } = reading();
    expect(validateRecord(valueless, OPTIONS)).toMatchObject({ ok: false, error: expect.stringContaining("value") });
  });

  it("refuses a malformed subject, naming the field", () => {
    expect(validateRecord(reading({ subject: "image:python" }), OPTIONS)).toMatchObject({
      ok: false,
      error: expect.stringContaining("reading.subject"),
    });
  });

  it("drops a field outside its contract, so a stray key never mints a second id", () => {
    const result = validateRecord({ ...reading(), run: recordId({ marker: "run" }) }, OPTIONS);
    expect(result).toEqual({ ok: true, record: reading() });
  });

  it("reads the value as data and cites nothing, even a value shaped as a record id", () => {
    expect(referencesOf(reading({ value: recordId(reading()) }) as never).citations).toEqual([]);
  });
});

describe("the clock is a reading an evaluation lists in its read-set", () => {
  const clock = reading({ subject: CLOCK_SUBJECT, value: "2026-01-01T00:00:00.000Z" });

  it("holds the instant handed to the evaluation as its value", () => {
    expect(validateRecord(clock, OPTIONS)).toEqual({ ok: true, record: clock });
  });

  it("refuses a clock reading whose value is no timestamp", () => {
    for (const fields of [{ value: 1767225600000 }, { value: "now" }]) {
      expect(validateRecord({ ...clock, ...fields }, OPTIONS)).toMatchObject({ ok: false });
    }
  });

  it("refuses a second spelling of one instant on the clock, so two machines mint one clock reading", () => {
    for (const value of ["2026-01-01T00:00:00Z", "2026-01-01T01:00:00.000+01:00", "2026-01-01T00:00:00.0Z"]) {
      expect(validateRecord({ ...clock, value }, OPTIONS), value).toMatchObject({ ok: false });
    }
  });

  it("is read by an evaluation under the record-id key, its consumed digest the reading's own", () => {
    const id = recordId(clock);
    expect(readEntryFor(id)).toEqual({ key: id, consumed: { sha256: id.slice("sha256:".length) } });
  });
});
