export interface Passage {
  readonly index: number;
  /** The first and last line, counted from 1, as a citation names them. */
  readonly from: number;
  readonly to: number;
  readonly text: string;
}

/** The source cut into passages of about `size` characters, each ending where a paragraph does, or
 * past the size at a line that ends a sentence where none does; past twice the size, at a line. */
export function passagesOf(source: string, size: number): Passage[] {
  const lines = source.split("\n");
  if (lines.at(-1) === "") {
    lines.pop();
  }
  const passages: Passage[] = [];
  let start = 0;
  let length = 0;
  const close = (end: number): void => {
    const text = lines.slice(start, end + 1).join("\n");
    if (text.trim() !== "") {
      passages.push({ index: passages.length, from: start + 1, to: end + 1, text: text + "\n" });
    }
    start = end + 1;
    length = 0;
  };
  for (const [at, line] of lines.entries()) {
    length += line.length + 1;
    const sentenceEnds = /[.!?]["')\]]?\s*$/.test(line) && (lines[at + 1] ?? "").trim() !== "";
    const paragraphEnds = (line.trim() === "" || sentenceEnds) && length >= size;
    const heading = /^#{1,6}\s/.test(lines[at + 1] ?? "") && length >= size / 2;
    if (paragraphEnds || heading || length >= 2 * size) {
      close(at);
    }
  }
  if (start < lines.length) {
    close(lines.length - 1);
  }
  return passages;
}

/** The citation a passage's statements rest on, stale once its words change. */
export function passageCitation(path: string, passage: Passage): string {
  return path + "#L" + passage.from + "-L" + passage.to;
}

/** The canon file a passage is written into: one per passage, numbered so they sort in order. */
export function passageFile(into: string, stem: string, passage: Passage): string {
  return into.replace(/\/+$/, "") + "/" + stem + "-" + String(passage.index).padStart(3, "0") + ".canon";
}

/** Whether a reply opens a canon fence it never closes, as one cut off at its output limit does. */
export function cutOff(reply: string): boolean {
  return /```(?:canon)?[^\n]*\n/.test(reply) && !/```(?:canon)?[^\n]*\n[\s\S]*?```/.test(reply);
}

/** The canon text inside a reply's first canon fence, else the whole reply. */
export function fencedCanon(reply: string): string {
  const found = /```(?:canon)?[^\n]*\n([\s\S]*?)(?:```|$)/.exec(reply);
  return (found === null ? reply : (found[1] as string)).trim() + "\n";
}
