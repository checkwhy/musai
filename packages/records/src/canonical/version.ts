import { versionString } from "./numbers.js";

/** The runner's version as every receipt's performer names it, so it enters the receipt's id:
 * bumped only when a change to how the runner performs a recipe would change what it observes. */
export const RUNNER_VERSION = versionString("1");
