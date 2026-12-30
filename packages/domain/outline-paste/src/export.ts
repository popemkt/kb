/**
 * An export (DESIGN.md → Outline formats, `node.export`): the projection of
 * some rows, written by a format's codec. One function, which `node.export`
 * runs and the page calls while a copy event runs, so a copy and the CLI
 * write the same text.
 */
import type { RefForm } from "@kb/model";
import type { NamesSomething, OutlineItem, OutlineParse, WriteOptions } from "./outline.ts";
import { outlineOfNodes, type OutlineGraph } from "./project.ts";

export interface ExportOptions {
  readonly format: string;
  readonly children: boolean;
  readonly fieldsAndTags: boolean;
  readonly refs: RefForm;
  readonly indent: "spaces" | "tabs";
}

/** What an export answers: the text, and what it is. */
interface Exported {
  readonly format: string;
  readonly mediaType: string;
  readonly text: string;
}

/** A text format on a family declaration. A write-only format has no reader. */
export interface TextFormat {
  readonly id: string;
  readonly label: string;
  readonly mediaType: string;
  readonly write: (items: readonly OutlineItem[], options: WriteOptions) => string;
  readonly writeHint?: string;
  /** Given `names`, leave marks that name nothing in the text. */
  readonly read?: (source: string, names?: NamesSomething) => OutlineParse;
  readonly readHint?: string;
  /** How to write the input, shown by the import tool when this reader is the default. */
  readonly grammar?: string;
  readonly readOrder?: number;
  /** Claim matching plain text on paste if the reader accepts it. */
  readonly pastePattern?: string;
}

type Reader = TextFormat & Required<Pick<TextFormat, "read">>;

/** The text codecs a build supplies, independent of which plugins are running. */
export class TextFormats {
  readonly all: readonly TextFormat[];
  readonly readers: readonly Reader[];
  readonly ids: readonly string[];

  readonly #pastes: { reader: Reader; pattern: RegExp }[] = [];

  constructor(declarations: readonly { readonly textFormats?: readonly TextFormat[] }[]) {
    this.all = declarations.flatMap((d) => d.textFormats ?? []);
    this.ids = this.all.map((f) => f.id);
    const duplicate = this.ids.find((id, i) => this.ids.indexOf(id) !== i);
    if (duplicate !== undefined) throw new Error(`duplicate text format ${duplicate}`);
    this.readers = this.all
      .filter((f): f is Reader => f.read !== undefined)
      .toSorted((a, b) => (a.readOrder ?? 0) - (b.readOrder ?? 0));
    for (const reader of this.readers) {
      if (reader.pastePattern === undefined) continue;
      try {
        this.#pastes.push({ reader, pattern: new RegExp(reader.pastePattern, "u") });
      } catch (cause) {
        throw new Error(`invalid paste pattern for text format ${reader.id}`, { cause });
      }
    }
  }

  get(id: string): TextFormat {
    const format = this.all.find((f) => f.id === id);
    if (format === undefined) throw new Error(`no outline format ${id}`);
    return format;
  }

  get defaultReader(): Reader {
    const first = this.readers[0];
    if (first === undefined) throw new Error("no text reader in this build");
    return first;
  }

  get defaults(): ExportOptions {
    const first = this.all[0];
    if (first === undefined) throw new Error("no text writer in this build");
    return {
      format: first.id,
      children: true,
      fieldsAndTags: true,
      refs: "label",
      indent: "spaces",
    };
  }

  /** Only claim text a format recognizes and can read with unresolved marks left as words. */
  paste(text: string): { tree: string; format: string } | null {
    for (const { reader, pattern } of this.#pastes) {
      if (pattern.test(text) && reader.read(text, () => false).ok)
        return { tree: text, format: reader.id };
    }
    return null;
  }

  /** The names for the CLI and, with reading or writing hints, the action catalog. */
  choices(direction: "read" | "write", hints: "ids" | "described"): string {
    const formats = direction === "read" ? this.readers : this.all;
    const names = formats.map((format, index) => {
      const hint = direction === "read" ? format.readHint : format.writeHint;
      const details = hints === "described" ? hint : undefined;
      const suffix =
        index === 0 ? (details !== undefined ? details + ", the default" : "default") : details;
      return suffix !== undefined ? `${format.id} (${suffix})` : format.id;
    });
    return names.length > 1
      ? names.slice(0, -1).join(", ") + " or " + names.at(-1)
      : names.join("");
  }

  /**
   * `rows` in `options.format`: written as the source, everything by id, when
   * references are written as ids, else as a person reads them.
   */
  export(rows: readonly string[], nodes: OutlineGraph, options: ExportOptions): Exported {
    const format = this.get(options.format);
    const items = outlineOfNodes(rows, nodes, {
      children: options.children,
      fieldsAndTags: options.fieldsAndTags,
      names: options.refs === "id" ? "ids" : "labels",
    });
    return {
      format: format.id,
      mediaType: format.mediaType,
      text: format.write(items, {
        refs: options.refs,
        indent: options.indent,
        nodeOf: nodes.nodeOf,
      }),
    };
  }
}
