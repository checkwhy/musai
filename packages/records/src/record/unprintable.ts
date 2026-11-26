const C1_END = 0x9f;

/** Whether a terminal would act on a code point rather than show it: a C0 or C1 control, a line
 * or paragraph separator, or a bidirectional formatting character. */
export function unprintableCode(code: number): boolean {
  return (
    code < 0x20 ||
    (code >= 0x7f && code <= C1_END) ||
    code === 0x061c ||
    code === 0x200e ||
    code === 0x200f ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069) ||
    code === 0x2028 ||
    code === 0x2029
  );
}
