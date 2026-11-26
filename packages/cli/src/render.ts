import type { Event, OperationDescriptor } from "@musai/api-core";
import { canonicalBytes, isKernelError, type NextCall } from "@musai/records";

/** The parsed `--json` flag alone picks the form, never whether stdout is a terminal. */
export function renderProjection(descriptor: OperationDescriptor, output: unknown, json: boolean): string {
  if (json) {
    return new TextDecoder().decode(canonicalBytes(output));
  }
  return descriptor.renderText(output);
}

/** Under `--json`, one closed shape a hook parses whether the call succeeded or refused; in text,
 * the refusal's detail, then each next call as `lineOf` spells it. */
export function renderRefusalProjection(
  error: unknown,
  json: boolean,
  lineOf: (call: NextCall) => string = ({ operation, input }) => `${operation} ${JSON.stringify(input)}`,
): string {
  if (!isKernelError(error)) {
    throw error;
  }
  if (json) {
    const shape = { code: error.code, reason: error.reason, about: error.about, detail: error.detail };
    return new TextDecoder().decode(canonicalBytes(error.next.length === 0 ? shape : { ...shape, next: error.next }));
  }
  return [error.detail, ...error.next.map((call) => `next: ${lineOf(call)}`)].join("\n");
}

export function renderEventLine(event: Event): string {
  return new TextDecoder().decode(canonicalBytes(event));
}
