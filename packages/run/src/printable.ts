import { unprintableCode } from "@musai/records";

/** Text kept on one line and in the order written, as the Go verifier's printable package keeps it:
 * a control, a line separator or a bidirectional formatting character escaped as `\uXXXX`. */
export function printable(text: string): string {
  return [...text]
    .map((character) => {
      const code = character.charCodeAt(0);
      return unprintableCode(code) ? `\\u${code.toString(16).padStart(4, "0")}` : character;
    })
    .join("");
}
