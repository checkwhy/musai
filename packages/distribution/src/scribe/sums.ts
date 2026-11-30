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

/** The moments where two readings state the sums two ways and another states nothing there, each
 * with the readings silent at it: the scene alone is worth asking those readers again. */
export function stalemates(texts: readonly string[], sums: ReadonlySet<string>): Map<string, number[]> {
  const byMoment = texts.map((text) => {
    const said = new Map<string, string[]>();
    for (const [key, lines] of sumLines(text, sums)) {
      const at = (lines[0] as SumLine).at;
      said.set(at, [...(said.get(at) ?? []), ...lines.map(() => key)]);
    }
    return new Map([...said].map(([at, keys]) => [at, keys.sort().join("\n")]));
  });
  const out = new Map<string, number[]>();
  for (const at of new Set(byMoment.flatMap((each) => [...each.keys()]))) {
    const ways = new Set(byMoment.flatMap((each) => (each.has(at) ? [each.get(at)] : [])));
    const silent = byMoment.flatMap((each, index) => (each.has(at) ? [] : [index]));
    if (ways.size > 1 && silent.length > 0) {
      out.set(at, silent);
    }
  }
  return out;
}

/** A reading's statements on the sums at one moment, as lines to add under it. */
export function linesAt(text: string, sums: ReadonlySet<string>, at: string): string[] {
  return [...sumLines(text, sums).values()]
    .flat()
    .filter((line) => line.at === at)
    .map((line) => line.words);
}
