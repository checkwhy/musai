interface SumLine {
  readonly at: string;
  readonly words: string;
  readonly index: number;
}

/** A canon file's statements on the named sums, keyed by moment and statement, in file order. */
export function sumLines(text: string, sums: ReadonlySet<string>): Map<string, SumLine[]> {
  const out = new Map<string, SumLine[]>();
  let at: string | null = null;
  for (const [index, line] of text.split("\n").entries()) {
    const block = /^@(\S+)(?:\s+(.*))?$/.exec(line);
    // As the build reads it: a bare `@moment` holds for every line below it until the next one.
    const here: string | null = block === null ? at : (block[1] as string);
    const words = block === null ? line : block[2];
    if (block !== null && block[2] === undefined) {
      at = here;
    }
    const key = here === null || words === undefined ? undefined : sumKey(here, words, sums);
    if (key !== undefined) {
      out.set(key, [...(out.get(key) ?? []), { at: here as string, words: (words as string).trim(), index }]);
    }
  }
  return out;
}

function sumKey(at: string, words: string, sums: ReadonlySet<string>): string | undefined {
  const statement = (words.split(";")[0] as string).split("#")[0] as string;
  const parts = /^\s*(.+?)\.([\p{L}\p{N}_'-]+)\s*([+=-])\s*(.+?)\s*$/u.exec(statement);
  if (parts === null || !sums.has(parts[2] as string)) {
    return undefined;
  }
  return [at, (parts[1] as string).trim() + "." + parts[2], parts[3], (parts[4] as string).replace(/\s+/g, "")].join(
    "\u0000",
  );
}
