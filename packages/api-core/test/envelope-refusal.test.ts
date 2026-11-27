import { describe, expect, test } from "vitest";
import { verbRefusal } from "../src/index.js";

describe("a module's refusal as a verb's", () => {
  test("a bound the invocation ran past reads over-budget, keeping the module's words", () => {
    for (const code of ["evaluation-limit", "time-limit", "memory-limit"] as const) {
      const refusal = verbRefusal("musai.world/build", { code, data: undefined, message: "ran past its limit" });
      expect(refusal.reason).toBe("over-budget");
      expect(refusal.message).toContain("ran past its limit");
    }
  });
});
