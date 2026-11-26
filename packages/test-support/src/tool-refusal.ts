export function toolRefusal(text: string): {
  readonly reason: string;
  readonly about: readonly string[];
  readonly detail: string;
} {
  const at = text.lastIndexOf("\n");
  const tail = /^\(refused as ([a-z-]+)(?:; it names (.*))?\)$/.exec(text.slice(at + 1));
  if (at === -1 || tail === null) {
    throw new Error(`no refusal reads in ${JSON.stringify(text)}`);
  }
  return { reason: tail[1]!, about: tail[2] === undefined ? [] : tail[2].split(", "), detail: text.slice(0, at) };
}
