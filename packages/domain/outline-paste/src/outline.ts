import type { NodeId, NodeLike, RefForm } from "@kb/model";

/** One value of a field line: inline after `::`, or one nested `- ` item. */
export interface OutlineValue {
  /** 1-based line in the source. */
  line: number;
  /** The value as written, trimmed; read as the field's type later. */
  raw: string;
}

/** A `name:: value` line, with its nested values. */
export interface OutlineField {
  line: number;
  name: string;
  values: OutlineValue[];
}

/** An item that becomes a node. */
export interface OutlineItem {
  line: number;
  /** The item's stored text. */
  text: string;
  /** Whether the text is a whole markdown document (`isDocumentOf`); no reader says so of an item. */
  document?: boolean;
  /** Tag names, in order. */
  tags: string[];
  fields: OutlineField[];
  children: OutlineItem[];
}

/** A mark as its line reads: a `#tag`, or a `name:: value` line with its values. */
type OutlineMark =
  | { readonly kind: "tag"; readonly line: number; readonly name: string }
  | ({ readonly kind: "field" } & OutlineField);

/**
 * Whether a mark names something where the outline is read. A reader handed
 * one leaves a mark that does not, and a mark its line cannot hold, as the words
 * it is written in; without one every mark is read, and one its line cannot
 * hold is refused.
 */
export type NamesSomething = (mark: OutlineMark) => boolean;

/** A mark left as words: its line, and the words it stayed. */
export interface OutlineWords {
  readonly kind: OutlineMark["kind"];
  readonly line: number;
  readonly text: string;
}

export type OutlineParse =
  | {
      ok: true;
      items: OutlineItem[];
      /** The marks left as words, in order: none unless the reader was handed a {@link NamesSomething}. */
      words: readonly OutlineWords[];
    }
  | { ok: false; line: number; reason: string };

/** The field names an outline writes, in order of first appearance. */
export function outlineFieldNames(items: readonly OutlineItem[]): string[] {
  const names = new Set<string>();
  const walk = (list: readonly OutlineItem[]): void => {
    for (const item of list) {
      for (const field of item.fields) names.add(field.name);
      walk(item.children);
    }
  };
  walk(items);
  return [...names];
}

/** What every writer is told. */
export interface WriteOptions {
  /** How a reference is written: its words, a `[[words]]` link, or its token as stored. */
  readonly refs: RefForm;
  /** Two spaces a level, or a tab. */
  readonly indent: "spaces" | "tabs";
  /** The graph a reference's words are read from. */
  readonly nodeOf: (id: NodeId) => Pick<NodeLike, "text" | "props"> | undefined;
}
