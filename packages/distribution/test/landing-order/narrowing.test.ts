import { straceRuns } from "@musai/test-support";
import { describe, test } from "vitest";
import { concludesAlikeHoweverLanded, SCENARIO_TIMEOUT, scenarioOfShard } from "../landing-order.js";

// The scenario traces what its claims read, which needs strace and a namespace for the command.
describe.skipIf(!(await straceRuns()))(
  "a workspace concludes the same from the same records, however their commits landed",
  () => {
    test("narrowing", { timeout: SCENARIO_TIMEOUT }, () =>
      concludesAlikeHoweverLanded(scenarioOfShard(import.meta.filename)),
    );
  },
);
