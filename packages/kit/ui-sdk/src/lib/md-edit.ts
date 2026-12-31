/**
 * Node text's DOM model: one element tree for inline markdown, whether it is
 * being read or edited (r1 D16).
 *
 * {@link renderInlineMarkdown} builds it from the stored string, and every
 * character of that string is in it: a formatted segment keeps its markup as
 * `.kb-md-mark` text beside the formatted element (hidden until revealed), so
 * {@link serializeEditable} reads the string straight back and a caret offset
 * into the DOM is an offset into the string. The two exceptions are atomic:
 * a reference renders as a non-editable run carrying its whole token, so a
 * raw ULID never faces the caret, and a media embed's element holds no text.
 */
import { isElementNode, isTextNode } from "./dom";
import {
  inlineSpanSource,
  isSafeHref,
  parseInlineSource,
  type InlineSeg,
  type InlineSpan,
  type RefState,
} from "@kb/model";
import { assetSrcUrl } from "./md-inline.ts";
import { refStateLook } from "./ref-state.ts";
export const KB_REF_ATTR = "data-kb-ref";
/** The id a rendered reference points at, read by click routing. */
export const KB_REF_ID_ATTR = "data-kb-ref-id";

/**
 * How a reference in text reads in the tree. The graph is
 * the surface's to read — this module knows none — so every surface hands
 * its look in (`refLookOf`, lib/ref-look.ts); a missing one is a compile
 * error, not an unnamed or uncoloured ref.
 */
export interface RefLook {
  /**
   * What its pill says, and the state of what it names, which `refStateLook`
   * draws: `words` for a token that never named a node (`@kb/model`'s
   * `mentionReading`).
   */
  readonly read: (mention: { readonly id: string; readonly label: string | undefined }) => {
    readonly name: string;
    readonly state: RefState | "words";
  };
  /**
   * The ink its label is drawn in, or null for the default link colour.
   * Links come in two kinds and the tree tells them apart: a reference is a
   * place in this graph and wears its target's colour, while a link leaves
   * the graph and wears the external-link mark (`.kb-md-link`, tokens.css).
   */
  readonly ink: (id: string) => string | null;
}

/** The custom property a reference's ink is carried in (`.kb-md-ref`, tokens.css). */
const REF_INK_VAR = "--kb-ref-ink";

/**
 * The classes inline markdown paints text with. Exported so the contrast
 * guard measures the classes actually written (`design-systems.test.ts`).
 */
export const INLINE_TEXT_CLASSES = {
  code: "kb-md-code",
  fence: "kb-md-pre",
  link: "kb-md-link",
  ref: "kb-md-ref",
  mark: "kb-md-mark",
} as const;

/** A formatted segment's wrapper: its marks and its formatted element. */
const INLINE_SEG_CLASS = "kb-md-seg";

/**
 * One node of markdown's element tree: text, or an element named by its DOM
 * tag and attributes. This is the one description of what markdown renders
 * as, inline ({@link inlineNodes}) or a document's blocks (`md-blocks.ts`);
 * {@link renderInlineMarkdown} builds it as live DOM and `md-view.tsx` as
 * React elements, and neither decides anything about markdown.
 */
export type MdNode =
  | string
  | {
      tag: string;
      attrs: Readonly<Record<string, string>>;
      /** CSS custom properties set on the element (a reference's ink). */
      vars?: Readonly<Record<string, string>>;
      children: readonly MdNode[];
    };

function h(tag: string, attrs: Readonly<Record<string, string>>, ...children: MdNode[]): MdNode {
  return { tag, attrs, children };
}

const mark = (source: string): MdNode[] =>
  source ? [h("span", { class: INLINE_TEXT_CLASSES.mark }, source)] : [];

function mediaNode(seg: Extract<InlineSeg, { t: "media" }>): MdNode {
  const src = assetSrcUrl(seg.href);
  const common = { src, contenteditable: "false" };
  if (seg.kind === "image") {
    return h("img", {
      ...common,
      class: "kb-md-media kb-md-media-img",
      alt: seg.alt,
      loading: "lazy",
    });
  }
  // No fallback text child: it would read back as part of the source.
  return h(seg.kind, {
    ...common,
    class: `kb-md-media kb-md-media-${seg.kind}`,
    "aria-label": seg.alt,
    controls: "",
    preload: "metadata",
  });
}

/**
 * Fenced code, in a node's text as in a document: verbatim and monospace. kb
 * has no highlighter, so the language is named (`data-lang`), not coloured.
 */
export function fenceNode(lang: string, ...lines: MdNode[]): MdNode {
  const attrs = { class: INLINE_TEXT_CLASSES.fence, ...(lang === "" ? {} : { "data-lang": lang }) };
  return h("pre", attrs, ...lines);
}

/**
 * The box of the line a trailing break opens: a break opens a line only if
 * something follows it, so a caret after it has a place to be. Ending the
 * text, it reads back as nothing ({@link breakSource}).
 */
const lastLine = (text: string): MdNode[] => (text.endsWith("\n") ? [h("br", {})] : []);

/** Whether `span` is fenced code nothing closes: the text's last lines are its code. */
const isOpenFence = (span: InlineSpan | undefined): boolean =>
  span?.seg.t === "fence" && span.close === "";

/** The element a formatted segment renders as, between its marks. */
function contentNode(
  span: InlineSpan,
  seg: Exclude<InlineSeg, { t: "text" } | { t: "ref" }>,
): MdNode {
  switch (seg.t) {
    case "bold":
      return h("strong", {}, seg.v);
    case "italic":
      return h("em", {}, seg.v);
    case "codeSpan":
      return h("code", { class: INLINE_TEXT_CLASSES.code }, seg.v);
    case "fence":
      return fenceNode(seg.lang, seg.v, ...(isOpenFence(span) ? lastLine(seg.v) : []));
    case "link":
      // Defense in depth: the parser already filters unsafe protocols.
      return isSafeHref(seg.href)
        ? h(
            "a",
            {
              class: INLINE_TEXT_CLASSES.link,
              href: seg.href,
              target: "_blank",
              rel: "noreferrer",
            },
            seg.label,
          )
        : h("span", {}, seg.label);
    case "media":
      return mediaNode(seg);
    default: {
      const unhandled: never = seg;
      throw new Error(`unhandled inline segment: ${JSON.stringify(unhandled)}`);
    }
  }
}

/**
 * A reference's token as one atom: the caret never enters it, and it reads
 * back as its token. It is a link while there is a node to open; one that is
 * gone, or was words all along, is a run of the text, so a click on it is a
 * click on the text round it.
 */
function refNode(token: string, seg: Extract<InlineSeg, { t: "ref" }>, refs: RefLook): MdNode {
  const { name, state } = refs.read(seg);
  const atom = { contenteditable: "false", [KB_REF_ATTR]: token };
  if (state === "words") return h("span", atom, name);
  const { attrs, said } = refStateLook(state, name);
  const worn = { class: INLINE_TEXT_CLASSES.ref, ...atom };
  const children = said === "" ? [name] : [name, h("span", { class: "sr-only" }, said)];
  if (state === "gone") return h("span", { ...worn, ...attrs }, ...children);
  const color = refs.ink(seg.id);
  return {
    tag: "a",
    attrs: { ...worn, href: `#${seg.id}`, title: seg.id, [KB_REF_ID_ATTR]: seg.id, ...attrs },
    ...(color === null ? {} : { vars: { [REF_INK_VAR]: color } }),
    children,
  };
}

function spanNode(span: InlineSpan, refs: RefLook): MdNode {
  const { seg } = span;
  if (seg.t === "text") return seg.v;
  if (seg.t === "ref") return refNode(span.open, seg, refs);
  return h(
    "span",
    { class: INLINE_SEG_CLASS },
    ...mark(span.open),
    contentNode(span, seg),
    ...mark(span.close),
  );
}

/** `text`'s inline element tree: every source character is in it (see the module doc). */
export function inlineNodes(text: string, refs: RefLook): MdNode[] {
  const spans = parseInlineSource(text).filter((span) => inlineSpanSource(span) !== "");
  const nodes = spans.map((span) => spanNode(span, refs));
  return isOpenFence(spans.at(-1)) ? nodes : [...nodes, ...lastLine(text)];
}

function toDom(node: MdNode): Node {
  if (typeof node === "string") return document.createTextNode(node);
  const element = document.createElement(node.tag);
  for (const [name, value] of Object.entries(node.attrs)) element.setAttribute(name, value);
  for (const [name, value] of Object.entries(node.vars ?? {})) {
    element.style.setProperty(name, value);
  }
  for (const child of node.children) element.appendChild(toDom(child));
  return element;
}

/**
 * Build `text`'s inline DOM into `el`, replacing what is there. Idempotent,
 * and the inverse of {@link serializeEditable}.
 */
export function renderInlineMarkdown(target: HTMLElement, text: string, refs: RefLook): void {
  target.replaceChildren(...inlineNodes(text, refs).map(toDom));
}

/** Set on a segment's wrapper while the selection touches it: its markup shows. */
const SEG_REVEAL = "data-md-reveal";

/** Two nodes' children are the same trees. */
function sameChildren(a: Node, b: Node): boolean {
  if (a.childNodes.length !== b.childNodes.length) return false;
  return Array.from(a.childNodes).every((child, i) => {
    const other = b.childNodes[i];
    return other !== undefined && sameTree(child, other);
  });
}

/** Two inline trees are the same, ignoring which segments are revealed. */
function sameTree(a: Node, b: Node): boolean {
  if (a.nodeType !== b.nodeType) return false;
  if (isTextNode(a)) return isTextNode(b) && a.data === b.data;
  if (isElementNode(a) && isElementNode(b)) {
    if (a.tagName !== b.tagName) return false;
    const attrs = (el: Element) =>
      el
        .getAttributeNames()
        .filter((n) => n !== SEG_REVEAL)
        .toSorted()
        .map((n) => `${n}=${el.getAttribute(n) ?? ""}`)
        .join("\n");
    if (attrs(a) !== attrs(b)) return false;
  }
  return sameChildren(a, b);
}

/**
 * Whether `el` already holds the tree {@link renderInlineMarkdown} builds for
 * `text`. Typing inside a segment keeps it; typing that opens or closes one
 * (the second `*` of `**`) does not, and the editor rebuilds.
 */
export function isCanonicalInline(el: HTMLElement, text: string, refs: RefLook): boolean {
  const probe = document.createElement("div");
  renderInlineMarkdown(probe, text, refs);
  // The host element is the surface's; only what is inside it is the text.
  return sameChildren(el, probe);
}

/**
 * Read an inline editor after the browser changed it: its serialized text and
 * caret, with the tree rebuilt around the caret when the typing changed what
 * the text means (the second `*` of `**`, breaking a link) and the markup
 * under the caret revealed. Typing that did not change the meaning leaves the
 * browser's DOM — and its native undo — alone.
 *
 * The one input step of every live-preview surface: node text and a text
 * field's value read typing through this, so they format the same way.
 *
 * While an IME is `composing`, the tree is its own: the text is read as it
 * stands and formats once the composition ends. A phone's keyboard composes
 * every word, so what the text offers must not wait for that.
 */
export function readInlineInput(
  el: HTMLElement,
  refs: RefLook,
  composing = false,
): { text: string; caret: number } {
  const text = serializeEditable(el);
  const caret = getCaretSerializedOffset(el);
  if (composing) return { text, caret };
  if (isCanonicalInline(el, text, refs)) revealMarkupAtSelection(el);
  else {
    renderInlineMarkdown(el, text, refs);
    setCaretSerializedOffset(el, caret);
  }
  return { text, caret };
}

/**
 * Put `text` in at the selection inside `el`, replacing what is selected,
 * with the caret after it: what typing it would leave, before the one input
 * step reads it ({@link readInlineInput}). False when the selection is not
 * in `el`, and nothing changes.
 */
export function insertAtSelection(el: HTMLElement, text: string): boolean {
  const selection = el.ownerDocument.getSelection();
  const range = selection === null || selection.rangeCount === 0 ? null : selection.getRangeAt(0);
  if (selection === null || range === null || !el.contains(range.commonAncestorContainer)) {
    return false;
  }
  range.deleteContents();
  const inserted = el.ownerDocument.createTextNode(text);
  range.insertNode(inserted);
  range.setStartAfter(inserted);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
  return true;
}

/**
 * A line break typed into `el` at the selection, as any character is: the
 * element hears it as input, so the surface that edits it reads and records
 * it as its own typing, once.
 */
export function insertLineBreak(el: HTMLElement): void {
  const view = el.ownerDocument.defaultView;
  if (view === null || !insertAtSelection(el, "\n")) return;
  el.dispatchEvent(new view.Event("input", { bubbles: true }));
}

/** Reveal the markup the selection touches ({@link revealMarkup}), wherever the browser moved it. */
export function revealMarkupAtSelection(el: HTMLElement): void {
  const sel = window.getSelection();
  revealMarkup(el, sel !== null && sel.rangeCount > 0 ? sel.getRangeAt(0) : null);
}

/**
 * Reveal the markup of every formatted segment `range` touches — a caret at
 * either edge of `**b**` counts — and hide the rest. Both sides are measured
 * as serialized offsets, so a caret resting in a hidden mark and one resting
 * in the text beside it agree.
 */
function revealMarkup(el: HTMLElement, range: Range | null): void {
  const inside = range !== null && el.contains(range.startContainer);
  const from = inside
    ? serializedOffsetOfBoundary(el, range.startContainer, range.startOffset)
    : null;
  const to = inside ? serializedOffsetOfBoundary(el, range.endContainer, range.endOffset) : null;
  for (const seg of Array.from(el.querySelectorAll(`.${INLINE_SEG_CLASS}`))) {
    const parent = seg.parentNode;
    const index = parent === null ? -1 : Array.from(parent.childNodes).indexOf(seg);
    const segFrom = parent === null ? null : serializedOffsetOfBoundary(el, parent, index);
    const segTo = parent === null ? null : serializedOffsetOfBoundary(el, parent, index + 1);
    const touched =
      from !== null &&
      to !== null &&
      segFrom !== null &&
      segTo !== null &&
      segFrom <= to &&
      from <= segTo;
    if (touched) seg.setAttribute(SEG_REVEAL, "");
    else seg.removeAttribute(SEG_REVEAL);
  }
}

function isBreak(element: Element): boolean {
  return element.tagName === "BR";
}

/** Whether `node` holds anything the text has: a character, a reference or a break. */
function holdsText(node: Node): boolean {
  if (isTextNode(node)) return node.data !== "";
  if (!isElementNode(node)) return false;
  if (isBreak(node) || node.hasAttribute(KB_REF_ATTR)) return true;
  return Array.from(node.childNodes).some(holdsText);
}

/**
 * The source a `<br>` in `root` stands for: a line break where a line follows
 * it, and nothing where it ends the text, since a break there opens no line.
 * The one reading of a break, for the text and for caret offsets alike. It
 * covers the box {@link inlineNodes} gives a trailing `\n` and the
 * placeholder a browser leaves in an editor it emptied, which typing then
 * goes in front of (DESIGN-UI.md → Outline editor, "Node text is one surface").
 */
function breakSource(br: Element, root: Node): string {
  for (let at: Node | null = br; at !== null && at !== root; at = at.parentNode) {
    for (let next = at.nextSibling; next !== null; next = next.nextSibling) {
      if (holdsText(next)) return "\n";
    }
  }
  return "";
}

function serializeNode(node: Node, root: Node): string {
  if (isTextNode(node)) return node.data;
  if (isElementNode(node)) {
    const token = node.getAttribute(KB_REF_ATTR);
    if (token !== null) return token;
    if (isBreak(node)) return breakSource(node, root);
    let out = "";
    for (const child of Array.from(node.childNodes)) out += serializeNode(child, root);
    return out;
  }
  return "";
}

/** Canonical markdown for the editor's current DOM. */
export function serializeEditable(el: HTMLElement): string {
  let out = "";
  for (const child of Array.from(el.childNodes)) out += serializeNode(child, el);
  return out;
}

interface MeasureState {
  root: Node;
  target: Node | null;
  offset: number;
  done: boolean;
  total: number;
}

function tokenLengthOf(el: Element): number {
  return el.getAttribute(KB_REF_ATTR)?.length ?? 0;
}

function measureUpTo(node: Node, state: MeasureState): void {
  if (state.done) return;
  if (node === state.target) {
    if (isTextNode(node)) {
      state.total += Math.min(state.offset, node.data.length);
    } else if (isElementNode(node)) {
      const token = node.getAttribute(KB_REF_ATTR);
      if (token !== null) {
        // Boundary inside an atomic pill: clamp to token edges.
        state.total += state.offset > 0 ? token.length : 0;
      } else {
        const kids = Array.from(node.childNodes).slice(0, state.offset);
        for (const kid of kids) measureUpTo(kid, state);
      }
    }
    state.done = true;
    return;
  }
  if (isTextNode(node)) {
    state.total += node.data.length;
    return;
  }
  if (isElementNode(node)) {
    const token = node.getAttribute(KB_REF_ATTR);
    if (token !== null) {
      state.total += tokenLengthOf(node);
      return;
    }
    if (isBreak(node)) {
      state.total += breakSource(node, state.root).length;
      return;
    }
    for (const kid of Array.from(node.childNodes)) measureUpTo(kid, state);
  }
}

/**
 * Character offset of the caret in the SERIALIZED string. Pills count as
 * their full token, so offsets align with stored node text (D06/D16).
 */
/**
 * Serialized offset of the DOM boundary (`container`, `offset`) inside `el`,
 * or null when the walk never reaches it. Pills count as their whole token,
 * so the result indexes the stored node text.
 */
export function serializedOffsetOfBoundary(
  el: HTMLElement,
  container: Node,
  offset: number,
): number | null {
  const state: MeasureState = { root: el, target: container, offset, done: false, total: 0 };
  // From `el` itself, so a boundary between its own children is reached too.
  measureUpTo(el, state);
  return state.done ? state.total : null;
}

export function getCaretSerializedOffset(el: HTMLElement | null | undefined): number {
  if (!el) return 0;
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return 0;
  const range = sel.getRangeAt(0);
  const endContainer = range.endContainer;
  if (!el.contains(endContainer)) return 0;
  return (
    serializedOffsetOfBoundary(el, endContainer, range.endOffset) ?? serializeEditable(el).length
  );
}

/** The selection inside `el`, as offsets into its source; null when it is collapsed or elsewhere. */
export function selectedSpan(el: HTMLElement): { start: number; end: number } | null {
  const selection = el.ownerDocument.getSelection();
  if (selection === null || selection.rangeCount === 0 || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  if (!el.contains(range.startContainer) || !el.contains(range.endContainer)) return null;
  const start = serializedOffsetOfBoundary(el, range.startContainer, range.startOffset);
  const end = serializedOffsetOfBoundary(el, range.endContainer, range.endOffset);
  return start === null || end === null || start === end
    ? null
    : { start: Math.min(start, end), end: Math.max(start, end) };
}

/**
 * What puts the selection inside `el` back where it is now, a caret or a span.
 * It is held as offsets into the source, so it stands when `el` draws the text
 * again meanwhile; in a text that is shorter by then, it goes to the end.
 */
export function heldSelection(el: HTMLElement): () => void {
  const end = getCaretSerializedOffset(el);
  const start = selectedSpan(el)?.start ?? end;
  return () => selectSerialized(el, start, end);
}

function inMark(node: Text): boolean {
  return node.parentElement?.classList.contains(INLINE_TEXT_CLASSES.mark) === true;
}

/** A place in the DOM the caret can rest. */
interface CaretPlace {
  readonly container: Node;
  readonly offset: number;
}

/** One of the places at an offset; `plain` is text outside markup. */
interface CaretCandidate extends CaretPlace {
  readonly plain: boolean;
}

/**
 * The caret's place at `offset` in `node`: none past the last break of fenced
 * code that a line closes, where no line of the code stands but the closing
 * line does.
 */
function placeIn(node: Text, offset: number): CaretCandidate[] {
  const pastCode =
    offset === node.data.length &&
    node.data.endsWith("\n") &&
    node.nextSibling === null &&
    node.parentElement?.classList.contains(INLINE_TEXT_CLASSES.fence) === true;
  return pastCode ? [] : [{ container: node, offset, plain: !inMark(node) }];
}

/** Place the caret at a serialized offset, and reveal the markup it lands in. */
export function setCaretSerializedOffset(el: HTMLElement, pos: number): void {
  selectSerialized(el, pos, pos);
}

/**
 * Select from one serialized offset to another, the markup there revealed
 * first: WebKit settles where a caret types as it is put, and one put past a
 * `**` still hidden types before it, inside the formatting it ends.
 */
function selectSerialized(el: HTMLElement, start: number, end: number): void {
  const [from, to] = [caretPlaceAt(el, start), caretPlaceAt(el, end)];
  const range = document.createRange();
  range.setStart(from.container, from.offset);
  range.setEnd(to.container, to.offset);
  revealMarkup(el, range);
  window.getSelection()?.setBaseAndExtent(from.container, from.offset, to.container, to.offset);
}

/**
 * Where the caret rests at a serialized offset, past any pill; past the end,
 * after the last content.
 *
 * An offset on a boundary has several DOM positions — the end of one text
 * node and the start of the next — and where the caret rests decides where
 * typing lands. A position outside the hidden markup wins: typing then goes
 * into the text beside a segment or inside its formatting, never into its
 * `**`, which would cost a rebuild for nothing.
 */
function caretPlaceAt(el: HTMLElement, pos: number): CaretPlace {
  const state = { remaining: Math.max(0, pos), stop: false };
  /** Every DOM position at the offset, in document order. */
  const candidates: CaretCandidate[] = [];

  const visit = (node: Node): void => {
    if (state.stop) return;
    if (isTextNode(node)) {
      const len = node.data.length;
      if (state.remaining > len) {
        state.remaining -= len;
        return;
      }
      candidates.push(...placeIn(node, state.remaining));
      // Strictly inside this node: no other position is the same offset.
      if (state.remaining < len) state.stop = true;
      state.remaining = 0;
      return;
    }
    if (!isElementNode(node)) return;
    if (isBreak(node)) {
      // A break a line follows is one character, with a caret place on either
      // side; one that ends the text is none, and the caret never rests past it.
      const parent = node.parentNode;
      if (parent === null || breakSource(node, el) === "") return;
      const index = Array.from(parent.childNodes).indexOf(node);
      if (state.remaining === 0) {
        candidates.push({ container: parent, offset: index, plain: true });
        state.stop = true;
        return;
      }
      state.remaining -= 1;
      if (state.remaining === 0)
        candidates.push({ container: parent, offset: index + 1, plain: true });
      return;
    }
    if (node.getAttribute(KB_REF_ATTR) === null) {
      for (const kid of Array.from(node.childNodes)) visit(kid);
      return;
    }
    // An atomic pill: the caret rests beside it, in its parent, never inside.
    const parent = node.parentNode;
    const index = parent === null ? 0 : Array.from(parent.childNodes).indexOf(node);
    if (candidates.length > 0 || state.remaining === 0) {
      if (parent !== null && candidates.length === 0) {
        candidates.push({ container: parent, offset: index, plain: false });
      }
      state.stop = true;
      return;
    }
    state.remaining = Math.max(0, state.remaining - tokenLengthOf(node));
    if (state.remaining === 0 && parent !== null) {
      candidates.push({ container: parent, offset: index + 1, plain: false });
    }
  };

  for (const child of Array.from(el.childNodes)) visit(child);

  return (
    candidates.find((c) => c.plain) ??
    candidates[0] ?? { container: el, offset: el.childNodes.length }
  );
}
