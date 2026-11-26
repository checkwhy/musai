import text from "../kernel.stave";
import type { Source } from "./session.js";

/** The kernel's own vocabulary, which every pack uses and the status of a claim is read under. */
export const kernel: Source = { file: "kernel.stave", text };
