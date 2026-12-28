/**
 * What a paste or a drop brings into a row's text, and who claims it
 * (DESIGN-UI.md → Paste and drop).
 *
 * The outline declares `outline.ingest` (its family's point definitions
 * hold the name), a chain: each handler says, as
 * data, which gestures and which kinds of data it takes (`match`). By
 * priority, each whose match holds is asked what the gesture makes, as data
 * too (`IngestOutcome`), and the first to make something claims it; one that
 * makes nothing declines, and the next is asked. The surface commits what
 * the claim makes: a handler never writes. What every handler declines is
 * the browser's own, and the last handler, {@link PASTE_TEXT}, takes every
 * paste of text, so only a drop can be.
 *
 * A text host offers a gesture through its {@link IngestPort}, which the
 * surface that draws it binds: the outline's runs the chain at its row, and a
 * canvas card's port handles attachments and text paste.
 */
import type { ContributionEntry } from "@kb/plugin";
import { excerptOf, isEmptyRow } from "@kb/model";
import type { OutlineFormatId } from "@kb/outline-paste";
import { browserHost } from "../host";
import { isImageFile } from "./image-files";
import type { AddedTree, HeldFromStart, TakenRow } from "./page-writes";
import { takesNewRows } from "./takes-rows";
import { KB_TEXT_TYPE } from "./text-copy";
import { toast, wordsOf } from "./toast";

/** How data came into the text. */
export type IngestGesture = "paste" | "drop";

/** What a paste or a drop carries, read once from its `DataTransfer`. */
export interface Ingested {
  readonly gesture: IngestGesture;
  /** Its data's types, as `DataTransfer.types` lists them (`text/plain`, `Files`). */
  readonly types: readonly string[];
  /** Its `text/plain`; empty when it has none. */
  readonly text: string;
  /**
   * The data of each other type it carries as a string (`text/html`, kb's
   * own flavours), keyed by type, read while its event runs.
   */
  readonly data: Readonly<Record<string, string>>;
  readonly files: readonly File[];
}

/** The row a gesture lands on: the node its text is, and that text. */
export interface IngestSite {
  readonly nodeId: string;
  readonly text: string;
}

/**
 * What a claimed gesture makes, which is written at the row: a tree of
 * nodes, as text in an outline format, with that format (DESIGN.md →
 * Outline formats), added after it in one transaction; a file, kept as an
 * asset and linked from its text; or text, which the text host puts in at
 * its caret the way typing is.
 */
type IngestOutcome =
  | { readonly tree: string; readonly format: OutlineFormatId }
  | { readonly attach: File }
  | { readonly text: string };

/**
 * The text host's own insertion: put `text` in at its selection, replacing
 * what is selected, the caret after it, and read the row back as typing is.
 */
type InsertText = (text: string) => void;

/** Which gestures a handler takes, as data: the gesture, the data's types, and a test of its text. */
export interface IngestMatch {
  readonly gestures: readonly IngestGesture[];
  /** The data carries one of these types. */
  readonly types: readonly string[];
  /** Its `text/plain` matches this regular expression's source, when given. */
  readonly pattern?: string;
}

export interface IngestHandler {
  readonly match: IngestMatch;
  /** Higher claims first; the outline's own sit at 0, and a tie goes to the first contributed. */
  readonly priority: number;
  /**
   * What the gesture makes at `site`, or null to decline it, so the next
   * handler is asked. It answers at once: whether the gesture is claimed is
   * decided while its event runs, before the browser's own would.
   */
  readonly ingest: (ingested: Ingested, site: IngestSite) => IngestOutcome | null;
}

/** What a text host offers a gesture to: the surface's, which names the row. */
export interface IngestPort {
  /**
   * Whether a drop of data of `types` may be claimed: asked while it is
   * dragged over, before its data can be read, so a pattern is not asked.
   */
  readonly accepts: (gesture: IngestGesture, types: readonly string[]) => boolean;
  /**
   * Offer it: true when it is claimed (the browser's own then does not run),
   * and the claim runs. Text it makes goes in through `insertText` at once,
   * while the gesture's event runs and its selection still stands.
   */
  readonly offer: (ingested: Ingested, insertText: InsertText) => boolean;
}

/** The types `data` leaves out: files, which are no string, and `text/plain`, which is `text`. */
const NOT_A_STRING = new Set(["Files", "text/plain"]);

/** A gesture's data, read once: its text, data and files are gone once its event returns. */
export function ingestedOf(gesture: IngestGesture, data: DataTransfer | null): Ingested {
  if (data === null) return { gesture, types: [], text: "", data: {}, files: [] };
  const types = [...data.types];
  return {
    gesture,
    types,
    text: data.getData("text/plain"),
    data: Object.fromEntries(
      types.filter((type) => !NOT_A_STRING.has(type)).map((type) => [type, data.getData(type)]),
    ),
    files: [...data.files],
  };
}

/** `match` takes a gesture of `gesture` carrying `types`, its text left unasked. */
function takes(match: IngestMatch, gesture: IngestGesture, types: readonly string[]): boolean {
  return match.gestures.includes(gesture) && match.types.some((type) => types.includes(type));
}

/** A match's `pattern` as a regular expression, or why it is none. */
function compiled(pattern: string): RegExp | Error {
  try {
    return new RegExp(pattern, "u");
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}

/** `match` takes `ingested`, its text and all. A pattern that is no regular expression takes nothing. */
function holds(match: IngestMatch, ingested: Ingested): boolean {
  if (!takes(match, ingested.gesture, ingested.types)) return false;
  if (match.pattern === undefined) return true;
  const pattern = compiled(match.pattern);
  return pattern instanceof RegExp && pattern.test(ingested.text);
}

/** `handlers` by the order they claim in: priority, higher first, then as listed. */
function byPriority(handlers: readonly IngestHandler[]): readonly IngestHandler[] {
  return handlers
    .map((handler, index) => ({ handler, index }))
    .toSorted((a, b) => b.handler.priority - a.handler.priority || a.index - b.index)
    .map(({ handler }) => handler);
}

/** A claim: the handler that made something of a gesture, and what it made. */
export interface IngestClaim {
  readonly handler: IngestHandler;
  readonly outcome: IngestOutcome;
}

/**
 * The claim on `ingested` at `site` among `handlers`: by priority, the first
 * whose match holds and that makes something. Null when every one declines.
 * A handler that throws declines too, and the person is told; so does one
 * that makes what the site has no room for (`fits`).
 */
export function claimOf(
  handlers: readonly IngestHandler[],
  ingested: Ingested,
  site: IngestSite,
  fits: (outcome: IngestOutcome) => boolean = () => true,
): IngestClaim | null {
  for (const handler of byPriority(handlers)) {
    if (!holds(handler.match, ingested)) continue;
    let outcome: IngestOutcome | null;
    try {
      outcome = handler.ingest(ingested, site);
    } catch (error) {
      toast(`A ${ingested.gesture} handler failed and was skipped: ${wordsOf(error)}`);
      continue;
    }
    if (outcome !== null && fits(outcome)) return { handler, outcome };
  }
  return null;
}

/**
 * Where the node `id` sits: its parent and its place among its parent's
 * children, or the top level (`parent: null`) for a root. The parent is
 * always named: an omitted one would mean the capture target.
 */
function placeOf(id: string): { readonly parent: string | null; readonly position?: number } {
  for (const node of browserHost().wireNodes()) {
    const at = node.children.indexOf(id);
    if (at >= 0) return { parent: node.id, position: at };
  }
  return { parent: null };
}

/** What a surface knows of the rows a person made there empty, to be written. */
export interface MadeRows {
  /** The values row `id` was made with; none when it was not made there. */
  readonly madeWith: (id: string) => HeldFromStart["props"];
  /** Row `id` is to stay: something is on its way into it. */
  readonly retain: (id: string) => void;
}

/** A surface that makes no row of its own. */
const NONE_MADE: MadeRows = { madeWith: () => [], retain: () => undefined };

/**
 * The row at `site`, when it is an empty one (`isEmptyRow`) with the text its
 * editor shows, which the graph may not hold yet; else null.
 */
function emptyRowAt({ nodeId, text }: IngestSite, made: MadeRows): TakenRow | null {
  const node = browserHost()
    .wireNodes()
    .find((n) => n.id === nodeId);
  const madeWith = made.madeWith(nodeId);
  return node !== undefined && isEmptyRow({ ...node, text }, { props: madeWith })
    ? { id: nodeId, madeWith }
    : null;
}

/** The row `id`'s text as the page holds it now, or undefined when it is gone. */
function textNow(id: string): string | undefined {
  return browserHost()
    .wireNodes()
    .find((n) => n.id === id)?.text;
}

/** Resolve once the page holds `id`: the server's row has reached the page. */
function reached(id: string): Promise<void> {
  const page = browserHost().graph;
  return new Promise((resolve) => {
    const arrived = (): boolean => {
      if (textNow(id) === undefined) return false;
      resolve();
      return true;
    };
    if (arrived()) return;
    const stop = page.subscribe(() => {
      if (arrived()) stop();
    });
  });
}

/** `words` as a sentence lists them, each once and clipped, the rest of a long list counted. */
function listed(words: readonly string[], most = 3): string {
  const once = [...new Set(words)].map((word) => excerptOf(word.replaceAll(/\s+/gu, " ")));
  const over = once.length - most;
  const shown = over > 1 ? [...once.slice(0, most), `${over} more`] : once;
  return shown.length < 2 ? shown.join("") : `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}`;
}

/** What words left as text say of themselves, by kind: one, and several. */
const NOT_HERE = {
  tag: ["is not a tag here", "are not tags here"],
  field: ["fits no field here", "fit no field here"],
  ref: ["is not a link here", "are not links here"],
} as const;

/** What a paste made and which of its words stayed text, as the person is told it. */
export function pastedNotice(made: number, text: AddedTree["text"]): string {
  const kinds = (["tag", "field", "ref"] as const).flatMap((kind) => {
    const words = new Set(text.filter((left) => left.kind === kind).map((left) => left.text));
    if (words.size === 0) return [];
    return [`${listed([...words])} ${NOT_HERE[kind][words.size === 1 ? 0 : 1]}`];
  });
  const stayed = new Set(text.map((left) => left.text)).size === 1 ? "it stayed" : "they stayed";
  return `Pasted ${made} ${made === 1 ? "node" : "nodes"}. ${kinds.join("; ")}, so ${stayed} as text.`;
}

/** What a person does to go on (dictated text presses no key): from then the caret is theirs to place. */
const GOES_ON = ["keydown", "beforeinput", "pointerdown"] as const;

/**
 * Do `work`, telling it whether the person has gone on since it began. Where
 * the focus is does not say: the page moves it itself, off a row that went.
 */
async function whileThere<A>(work: (there: () => boolean) => Promise<A>): Promise<A> {
  const gone = new AbortController();
  for (const act of GOES_ON)
    window.addEventListener(act, () => gone.abort(), { capture: true, signal: gone.signal });
  try {
    return await work(() => !gone.signal.aborted);
  } finally {
    gone.abort();
  }
}

/**
 * Add `tree` after the row `site` names, in one transaction, and put the
 * caret at the end of the last node it made, every row above it that the tree
 * made open. A tag, a field or a reference the tree names that is not here
 * stays text, and the person is told which. An empty row was
 * where the person meant the tree to go: the tree takes its place (`addTree`'s
 * `over`). The caret goes to the last row the server answered when that row
 * reaches the page, unless the person has gone on meanwhile: a server that is
 * away answers when it is back. A top-level row's tree goes to the top level,
 * at its end, never to the capture target.
 */
async function addTreeAt(
  tree: string,
  format: OutlineFormatId,
  site: IngestSite,
  made: MadeRows,
  there: () => boolean,
): Promise<void> {
  const host = browserHost();
  const over = emptyRowAt(site, made);
  const { parent, position } = placeOf(site.nodeId);
  const added = await host.writes.addTree(tree, format, {
    parent,
    ...(position === undefined ? {} : { position: over === null ? position + 1 : position }),
    ...(over === null ? {} : { over }),
  });
  if (added === null) return;
  const { ids, text } = added;
  if (text.length > 0) toast(pastedNotice(ids.length, text), "info");
  const last = ids.at(-1);
  if (last === undefined) return;
  await reached(last);
  host.expandAncestors(...ids);
  if (there()) host.activateNode(last, textNow(last)?.length);
}

/**
 * Write what a claim made at `site`. Text goes in before the first await, so
 * while the gesture's event runs.
 */
async function commitIngest(
  outcome: IngestOutcome,
  site: IngestSite,
  insertText: InsertText,
  made: MadeRows,
): Promise<void> {
  if ("text" in outcome) return insertText(outcome.text);
  if ("tree" in outcome) {
    const { tree, format } = outcome;
    return whileThere((there) => addTreeAt(tree, format, site, made, there));
  }
  made.retain(site.nodeId);
  await browserHost().writes.attachFileToNode(site.nodeId, outcome.attach);
}

/**
 * A text host's port onto `handlers`, at the row `site` names when a
 * gesture comes: the claim is decided at once, and what it makes is written
 * there after. A surface where a person makes empty rows says what it knows
 * of them (`made`): the row an attachment goes into is kept as soon as the
 * claim is made, before the upload awaits.
 */
export function ingestPort(
  handlers: () => readonly IngestHandler[],
  site: () => IngestSite,
  made: MadeRows = NONE_MADE,
): IngestPort {
  return {
    accepts: (gesture, types) => handlers().some(({ match }) => takes(match, gesture, types)),
    offer: (ingested, insertText) => {
      const at = site();
      // Rows go after the row, in its frame.
      const fits = (outcome: IngestOutcome) =>
        !("tree" in outcome) || takesNewRows(placeOf(at.nodeId).parent);
      const claim = claimOf(handlers(), ingested, at, fits);
      if (claim === null) return false;
      void commitIngest(claim.outcome, at, insertText, made).catch((error: unknown) => {
        toast(`Nothing was made of that ${ingested.gesture}: ${wordsOf(error)}`);
      });
      return true;
    },
  };
}

/** What a page half writes of a handler: its match and priority, and its text as outline paste text. */
export interface IngestForm {
  readonly match: IngestMatch;
  readonly priority: number;
  /** The gesture's text as outline paste text, or null to decline it: the next handler is asked. */
  readonly transform: (text: string) => string | null;
}

/**
 * The `outline.ingest` contribution for a handler whose transform is
 * text in, outline out: what it makes is the nodes its outline says, which
 * the page adds after the row. A pattern that is no regular expression
 * throws where its plugin applies.
 */
export function provideIngest(id: string, form: IngestForm): ContributionEntry<IngestHandler> {
  const pattern = form.match.pattern === undefined ? null : compiled(form.match.pattern);
  if (pattern instanceof Error) {
    throw new Error(
      `paste handler ${id}: its pattern is no regular expression: ${pattern.message}`,
      {
        cause: pattern,
      },
    );
  }
  return {
    id,
    value: {
      match: form.match,
      priority: form.priority,
      ingest: ({ text }) => {
        // The transform runs here, in the page, at T3: GAP [[01M73WFP42V98AA4VRG8JBQQ2N]].
        const tree = form.transform(text);
        return tree === null ? null : { tree, format: "tana" };
      },
    },
  };
}

/** Attach the first file from a drop or the first image from a paste. */
export const ATTACH_FILE: IngestHandler = {
  match: { gestures: ["drop", "paste"], types: ["Files"] },
  priority: 0,
  ingest: ({ gesture, files }) => {
    const file = gesture === "paste" ? files.find(isImageFile) : files[0];
    return file === undefined ? null : { attach: file };
  },
};

/**
 * A paste's `text/plain` as it goes into the text: every line break as
 * `\n`, a non-breaking space as a space, and one trailing line break
 * dropped. A copied line carries that break, and in the text it would open
 * an empty last line.
 */
export function pastedText(text: string): string {
  return text.replaceAll(/\r\n?/gu, "\n").replaceAll("\u00A0", " ").replace(/\n$/u, "");
}

/** Any paste of text, put in at the caret as {@link pastedText} reads it: the chain's last handler. */
export const PASTE_TEXT: IngestHandler = {
  match: { gestures: ["paste"], types: ["text/plain"] },
  priority: -1,
  ingest: ({ text }) => ({ text: pastedText(text) }),
};

/**
 * kb's own text pasted: the source a text selection's copy put
 * (`KB_TEXT_TYPE`), references as tokens, put in at the caret as any pasted
 * text is, so a reference copied out of a row is a reference again. It is
 * kb's own source, so it is not normalised as {@link pastedText} reads a
 * paste; above every family's handler, since it is exactly what was copied.
 */
export const PASTE_KB_TEXT: IngestHandler = {
  match: { gestures: ["paste"], types: [KB_TEXT_TYPE] },
  priority: 100,
  ingest: ({ data }) => {
    const source = data[KB_TEXT_TYPE];
    return source === undefined ? null : { text: source };
  },
};
