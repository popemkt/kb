let segmenter: Intl.Segmenter | undefined;

/** `text`'s characters as a reader sees them: an emoji or an accented letter is one, and a cut never splits it. */
export function graphemes(text: string): string[] {
  segmenter ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
  return Array.from(segmenter.segment(text), (part) => part.segment);
}
