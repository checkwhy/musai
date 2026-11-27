import { describe, expect, test } from "vitest";
import { type InstalledOperation, readerDescriptor, verbRefusal } from "../src/index.js";

describe("a module's refusal as a verb's", () => {
  test("a bound the invocation ran past reads over-budget, keeping the module's words", () => {
    for (const code of ["evaluation-limit", "time-limit", "memory-limit"] as const) {
      const refusal = verbRefusal("musai.world/build", { code, data: undefined, message: "ran past its limit" });
      expect(refusal.reason).toBe("over-budget");
      expect(refusal.message).toContain("ran past its limit");
    }
  });

  test("a reader declares over-budget, so one that runs past its bound is refused as such", () => {
    const entry = {
      kind: "reader",
      id: "m/read",
      version: 1,
      input: { type: "object", properties: {} },
      documentation: "reads",
    };
    const installed = { moduleName: "m", verb: "read", entry } as unknown as InstalledOperation;
    expect(readerDescriptor(installed).reasons).toContain("over-budget");
  });
});
