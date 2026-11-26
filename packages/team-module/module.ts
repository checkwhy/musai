import { teamModule } from "./team.ts";

/** The envelope's one export; every hold lives in the records, so one build serves every team. */
export const invoke = teamModule("musai.team");
