import { browserHost, tagChipColors, tagColorOf, tagPalette, useGraphRead } from "@kb/ui-sdk";
import { Fragment } from "react";

/** Tags by name, each in its own colour, as its chip's words are. */
export function TagNames({
  tags,
  between,
}: {
  readonly tags: readonly string[];
  /** What stands between two of them. */
  readonly between: string;
}) {
  const { schema } = useGraphRead();
  const palette = tagPalette(browserHost().wireNodes());
  return tags.map((id, at) => (
    <Fragment key={id}>
      {at > 0 && between}
      <span style={{ color: tagChipColors(tagColorOf(id, palette)).color }}>
        #{schema.get(id)?.text ?? id}
      </span>
    </Fragment>
  ));
}

/** Where a part comes from: the tags that offer a field, else the extension that draws it. */
export interface Source {
  readonly text: string;
  readonly tags: readonly string[];
}

export function SourceName({ source: { text, tags } }: { readonly source: Source }) {
  return tags.length > 0 ? <TagNames tags={tags} between=" · " /> : text;
}
