export const JS = /^(js|javascript|mjs|cjs|node|ts|typescript|mts)$/;
export const PY = /^(py|python|python3|pycon|pyrepl|doctest)$/;

/** Whether an example states what it gives: a `//=>` or a commented value after a statement in
 * JavaScript, an interactive `>>>` session in Python. */
export function statesAResult(lang: string, code: string): boolean {
  const lower = lang.toLowerCase();
  if (JS.test(lower)) {
    return /\/\/\s*(=>|→)/.test(code) || /^\s*\/\*\s*$/m.test(code);
  }
  return PY.test(lower) && /^\s*>>>\s/m.test(code);
}
