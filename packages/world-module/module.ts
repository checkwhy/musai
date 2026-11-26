import { worldModule } from "./world.ts";

/** The envelope's one export; every world lives in its records, so one build serves them all. */
export const invoke = worldModule("musai.world");
