import { describe, test } from "vitest";
import { concludesAlikeHoweverLanded, SCENARIO_TIMEOUT, scenarioOfShard } from "../landing-order.js";

describe("a workspace concludes the same from the same records, however their commits landed", () => {
  test("folder-into-repository", { timeout: SCENARIO_TIMEOUT }, () =>
    concludesAlikeHoweverLanded(scenarioOfShard(import.meta.filename)),
  );
});
