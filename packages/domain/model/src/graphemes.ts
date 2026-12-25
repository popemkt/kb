let segmenter: Intl.Segmenter | undefined;

/** `text`'s characters as a reader sees them: an emoji or an accented letter is one, and a cut never splits it. */
export function graphemes(text: string): string[] {
  segmenter ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
  return Array.from(segmenter.segment(text), (part) => part.segment);
}

/** How many characters of a text a sentence quotes. */
const QUOTED = 40;

/** `text` as a sentence quotes it, to tell it from another: its start, and `…` where it goes on. */
export function excerptOf(text: string): string {
  const said = graphemes(text);
  return said.length > QUOTED ? `${said.slice(0, QUOTED).join("")}…` : text;
}
