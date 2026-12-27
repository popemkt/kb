/**
 * The picker engine: choosing nodes from a candidate set by typing.
 *
 * Every place kb asks "which node?" is this one gesture over a different
 * candidate set — a ref or options field value, a `[[` reference in text, a
 * tag or a field to add, a node to reference, an ontology's include/extends
 * lists, a node to place on a canvas. They differ only in where candidates
 * come from, whether a new one may be minted, and what a pick writes. So the
 * matching, the ranking, the create row and the keys are stated once, here
 * and in `use-picker.ts`, and the one list (`components/ui/picker-list`)
 * draws the result. A surface that needs a picker supplies candidates and a
 * write; it never ranks or handles an arrow key itself.
 *
 * Pure: no React runtime, no DOM.
 */
import type { ReactNode } from "react";
import { isNodeIdShaped, isSysPrefixed } from "@kb/model";

/** One node a picker may offer, as the picker sees it. */
export interface PickerCandidate {
  readonly id: string;
  /**
   * What the row shows and what a query is matched against: the node's name.
   * Blank, the node has none, and only an id match offers it.
   */
  readonly label: string;
  /** Leading glyph drawn before the label. */
  readonly glyph?: ReactNode;
  /** Muted text after the label (e.g. "already extends"). */
  readonly note?: string;
  /**
   * Where the node `id` is, in a word or two, asked only for a row that
   * shares its name with another offered: its note, when it has no other.
   */
  readonly place?: (id: string) => string | undefined;
  /**
   * Muted words under the label, one line: the node's description
   * (`descriptionOf`), so a person tells two like-named nodes apart. Null
   * or absent: none.
   */
  readonly hint?: string | null;
  /**
   * The words the node holds beside its name, a line each: a document's
   * text, or the text a title is built from. A query's words may be found in
   * it, and the row then shows the line that holds them in the hint's place.
   */
  readonly body?: string;
  /** Shown, but not pickable. */
  readonly disabled?: boolean;
  /** Discoverable by label or an explicit system id search, without an empty-query row. */
  readonly queryOnly?: boolean;
  /** Picking it does something with the words typed, whatever they are, so any query offers it. */
  readonly takesQuery?: boolean;
}

/** A half-open `[from, to)` range of a label that the query matched. */
export type MatchRange = readonly [number, number];

/** The id of the row that mints a node from the query. Never a node id. */
export const CREATE_ROW_ID = "\u0000create";

export type PickerRow =
  | {
      readonly kind: "item";
      readonly id: string;
      readonly label: string;
      readonly glyph?: ReactNode;
      readonly note?: string;
      readonly hint?: string;
      /** Where the query landed in `hint`, when that is a line of the node's body. */
      readonly hintMatches?: readonly MatchRange[];
      readonly disabled: boolean;
      /** Where the query landed in `label`, for highlighting. */
      readonly matches: readonly MatchRange[];
      /** Already a value of the field being picked for. */
      readonly selected: boolean;
    }
  | {
      readonly kind: "create";
      readonly id: typeof CREATE_ROW_ID;
      /** The name the new node gets: the query, trimmed. */
      readonly name: string;
    };

export interface PickerQuery {
  readonly query: string;
  /** Ids already picked; their rows are marked, and stay pickable (a toggle). */
  readonly selected?: ReadonlySet<string>;
  /**
   * Offer to mint a node named by the query, when the query names no
   * candidate exactly: after the rows that match it, before the guesses.
   */
  readonly canCreate?: boolean;
  /** At most this many item rows (the create row is extra). */
  readonly limit?: number;
  /**
   * The candidates this picker does not offer. Their names are taken all the
   * same: it does not offer to create one of them again.
   */
  readonly leaveOut?: (id: string) => boolean;
}

/**
 * How a candidate can answer a query, best first. Up to `any` the match is
 * strong (`LAST_STRONG`): the query's words start words of the name, close
 * together, or of what the node says beside it, or it names the id. The
 * others are guesses, which rank below the row that makes a node by the
 * query's name, so Enter on a new name (Tom) never picks one (a note on
 * custom fields).
 */
const RANK = {
  /** The name is the query. */
  exact: 0,
  /** The name is the query, but for its accents. */
  unaccented: 1,
  /** The name starts with the query. */
  start: 2,
  /** The query starts a word of the name. */
  wordStart: 3,
  /** Each of the query's words starts a word of the name. */
  wordStarts: 4,
  /** The query names the id (`namesId`). */
  id: 5,
  /** Each of the query's words starts a word of the name or of the body, one of them of the body alone. */
  body: 6,
  /** The candidate takes any query (`takesQuery`). */
  any: 7,
  /** The query is inside a word of the name. */
  within: 8,
  /** Each of the query's words is in the name, some inside a word. */
  words: 9,
  /** Each of the query's words is in the name, further apart than `WORDS_APART`. */
  strewn: 10,
  /** The query's letters start words that follow one another (`bav` in "Binary assets & VCS"). */
  initials: 11,
  /** The query's letters sit close together, in order (`dpi` in "Data pipeline"). */
  compact: 12,
} as const;

/** The last rank that is no guess. */
const LAST_STRONG = RANK.any;

/**
 * The letters a query's words may span in a name and still mean it: about a
 * line. A note of a few hundred holds the words of most short sentences.
 */
const WORDS_APART = 64;

/** How many letters `guess` needs at least: any two are in too many names. */
const GUESS_LETTERS = 3;

/**
 * How many letters of an id a query needs: of a word, as an id a family
 * writes ends in, and of a ULID, whose letters mean nothing, so that only
 * one copied from somewhere finds its node.
 */
const ID_LETTERS = { word: 2, ulid: 6 } as const;

/** How well a candidate answers a query. */
interface Match {
  readonly rank: keyof typeof RANK;
  /** Breaks ties within a rank: how far apart the words or letters matched are. */
  readonly spread: number;
  /** Where the query landed in the name as folded (`foldName`). */
  readonly ranges: readonly MatchRange[];
}

/** A query as the engine reads it (`readQuery`). */
interface NameQuery {
  /** The name it spells, its case ignored but not its accents. */
  readonly name: string;
  /** Its words, folded, and those words as one phrase. */
  readonly words: readonly string[];
  readonly phrase: string;
}

/** A name with its case ignored, however its accents are encoded. */
const caseless = (name: string): string => name.trim().normalize("NFC").toLowerCase();

const ACCENTS = /[\u0300-\u036f]/g;
/** Letters whose stroke Unicode does not split off as an accent, by the letter a person types. */
const STROKED: Readonly<Record<string, string>> = { đ: "d", ħ: "h", ł: "l", ø: "o" };
const NOT_ASCII = /[\u0080-\uffff]/;

/** `name` with its case and its accents dropped: what a query is matched against. */
function foldName(name: string): string {
  const lower = name.toLowerCase();
  if (!NOT_ASCII.test(lower)) return lower;
  return lower
    .normalize("NFD")
    .replace(ACCENTS, "")
    .replace(/[đħłø]/g, (letter) => STROKED[letter] ?? letter);
}

/** What matching reads of a candidate. */
type Named = Pick<PickerCandidate, "id" | "label" | "body" | "queryOnly" | "takesQuery">;

/** A candidate as a query is matched against it. */
interface Read {
  /** Its name, folded. */
  readonly name: string;
  /** Its body, folded; "" when it has none. */
  readonly body: string;
  /** The part of its id a query may name: the last dot-separated one, or all of a ULID. */
  readonly idPart: string;
  /** How many letters of `idPart` a query needs. */
  readonly idLetters: number;
}

/** What each candidate reads as, kept while the candidate is: every letter typed asks for them all. */
const reads = new WeakMap<Named, Read>();

function readOf(candidate: Named): Read {
  const held = reads.get(candidate);
  if (held !== undefined) return held;
  const id = candidate.id.toLowerCase();
  // Uppercasing leaves the ULID shape intact and excludes the model's lowercase reserved ids.
  const ulid = isNodeIdShaped(id.toUpperCase());
  const read = {
    name: foldName(candidate.label),
    body: foldName(candidate.body ?? ""),
    idPart: ulid ? id : id.slice(id.lastIndexOf(".") + 1),
    idLetters: ulid ? ID_LETTERS.ulid : ID_LETTERS.word,
  };
  reads.set(candidate, read);
  return read;
}

/**
 * The ranges of `label` that `ranges` of its folded form stand for: folding
 * drops an accent written as a letter of its own, so places in the two differ.
 */
function rangesOfLabel(label: string, ranges: readonly MatchRange[]): readonly MatchRange[] {
  if (ranges.length === 0 || !NOT_ASCII.test(label)) return ranges;
  /** Where the letter each folded place came from starts; then the label's end. */
  const starts: number[] = [];
  let at = 0;
  for (const letter of label) {
    for (let left = foldName(letter).length; left > 0; left--) starts.push(at);
    at += letter.length;
  }
  starts.push(at);
  const start = (place: number) => starts[place] ?? at;
  // A range ends where the next letter starts, so it keeps its accents.
  return ranges.map(([from, to]) => {
    const last = start(to - 1);
    const end = starts.find((next, place) => place >= to && next > last) ?? at;
    return [start(from), end];
  });
}

/** `query` read once, for every candidate it is matched against. */
export function readQuery(query: string): NameQuery {
  const words = foldName(query)
    .split(/\s+/)
    .filter((word) => word !== "");
  return { name: caseless(query), words, phrase: words.join(" ") };
}

const WORD_LETTER = /[\p{L}\p{N}]/u;
/**
 * What a place inside a word follows: a digit, or a letter of a script with
 * capitals. Those put spaces between words; one that does not (Chinese,
 * Thai) may start a word anywhere.
 */
const INSIDE_WORD = /[\p{Cased}\p{N}]/u;

/** Whether place `i` of `text` starts a word. */
const startsWord = (text: string, i: number): boolean =>
  i === 0 || !INSIDE_WORD.test(text.charAt(i - 1));

/** Where `part` first starts a word of `text`, or -1. */
function wordStartOf(text: string, part: string): number {
  let i = text.indexOf(part);
  while (i >= 0 && !startsWord(text, i)) i = text.indexOf(part, i + 1);
  return i;
}

/** Ranges in order, those that touch or overlap as one. */
function merged(ranges: readonly MatchRange[]): MatchRange[] {
  const out: Array<[number, number]> = [];
  for (const [from, to] of ranges.toSorted((a, b) => a[0] - b[0])) {
    const last = out.at(-1);
    if (last !== undefined && last[1] >= from) last[1] = Math.max(last[1], to);
    else out.push([from, to]);
  }
  return out;
}

const letters = (places: readonly number[]): MatchRange[] =>
  merged(places.map((place) => [place, place + 1]));

/** Where each of `words` is in `text`, in any order: at a word start where it has one. */
function wordsMatch(text: string, words: readonly string[]): Match | null {
  const found: MatchRange[] = [];
  let rank: Match["rank"] = "wordStarts";
  for (const word of words) {
    let at = wordStartOf(text, word);
    if (at < 0) {
      rank = "words";
      at = text.indexOf(word);
    }
    if (at < 0) return null;
    found.push([at, at + word.length]);
  }
  const ranges = merged(found);
  const spread = (ranges.at(-1)?.[1] ?? 0) - (ranges[0]?.[0] ?? 0);
  return { rank: spread > WORDS_APART ? "strewn" : rank, spread, ranges };
}

/** Where the words of `text` that follow one another start with `phrase`'s letters, or null. */
function initials(text: string, phrase: string): number[] | null {
  /** The start of the next word after place `i`, or -1. */
  const nextWord = (i: number): number => {
    let at = i + 1;
    while (at < text.length && !(startsWord(text, at) && WORD_LETTER.test(text.charAt(at)))) at++;
    return at < text.length ? at : -1;
  };
  const first = phrase.charAt(0);
  for (let i = text.indexOf(first); i >= 0; i = text.indexOf(first, i + 1)) {
    if (!startsWord(text, i)) continue;
    const at = [i];
    while (at.length < phrase.length) {
      const next = nextWord(at.at(-1) ?? 0);
      if (next < 0 || text[next] !== phrase[at.length]) break;
      at.push(next);
    }
    if (at.length === phrase.length) return at;
  }
  return null;
}

/** Where `phrase`'s letters are in `text`, in order, or null. */
function subsequence(text: string, phrase: string): number[] | null {
  const at: number[] = [];
  let from = 0;
  for (const letter of phrase) {
    const next = text.indexOf(letter, from);
    if (next < 0) return null;
    at.push(next);
    from = next + letter.length;
  }
  return at;
}

/**
 * What a query of `GUESS_LETTERS` or more may stand for in a name that does
 * not hold it: the initials of words that follow one another, or letters
 * that sit close together. Letters strewn across a long name are no match:
 * every long name "contains" every short query that way.
 */
function guess(text: string, phrase: string): Match | null {
  if (phrase.length < GUESS_LETTERS) return null;
  const at = subsequence(text, phrase);
  if (at === null) return null;
  const words = initials(text, phrase);
  if (words !== null) return { rank: "initials", spread: 0, ranges: letters(words) };
  const spread = (at.at(-1) ?? 0) - (at[0] ?? 0);
  return spread <= at.length * 2 ? { rank: "compact", spread, ranges: letters(at) } : null;
}

/** With nothing typed, every candidate is offered, in its source's order. */
const UNASKED: Match = { rank: "start", spread: 0, ranges: [] };

/** How well a candidate's name, or its id, answers `query`. */
function matchName(candidate: Named, read: Read, query: NameQuery): Match | null {
  const { phrase, words } = query;
  const text = read.name;
  const at = text.indexOf(phrase);
  if (at >= 0) {
    const landed = (rank: Match["rank"], from: number): Match => ({
      rank,
      spread: 0,
      ranges: [[from, from + phrase.length]],
    });
    if (text.trim() === phrase) {
      return landed(caseless(candidate.label) === query.name ? "exact" : "unaccented", at);
    }
    if (at === 0) return landed("start", at);
    const word = wordStartOf(text, phrase);
    return word >= 0 ? landed("wordStart", word) : landed("within", at);
  }
  return (
    (words.length > 1 ? wordsMatch(text, words) : null) ??
    (namesId(candidate, read, phrase) ? { rank: "id", spread: 0, ranges: [] } : guess(text, phrase))
  );
}

/** Whether each word of a query starts a word of the name or of the body, and where in the name. */
function matchBody({ name, body }: Read, { words }: NameQuery): Match | null {
  if (body === "") return null;
  if (!words.every((word) => wordStartOf(name, word) >= 0 || wordStartOf(body, word) >= 0)) {
    return null;
  }
  return { rank: "body", spread: 0, ranges: wordStartsIn(name, words) };
}

/** Where `words` start words of `text`: those that do. */
function wordStartsIn(text: string, words: readonly string[]): MatchRange[] {
  return merged(
    words.flatMap((word): MatchRange[] => {
      const at = wordStartOf(text, word);
      return at < 0 ? [] : [[at, at + word.length]];
    }),
  );
}

/**
 * How well a candidate answers `query`, or null when it does not (`RANK`).
 * Case and accents are ignored. The ranges are the match's places in the name.
 */
export function matchCandidate(candidate: Named, query: NameQuery): Match | null {
  const read = readOf(candidate);
  if (query.phrase === "") return read.name.trim() === "" ? null : UNASKED;
  if (candidate.takesQuery === true) return { rank: "any", spread: 0, ranges: [] };
  const byName = matchName(candidate, read, query);
  if (byName !== null && RANK[byName.rank] <= LAST_STRONG) return byName;
  return matchBody(read, query) ?? byName;
}

/**
 * Whether `phrase` names a candidate by its id: the start of a system id
 * typed out, or a part of its last word or of a ULID (`ID_LETTERS`). One
 * offered through search alone (`queryOnly`) is found by the first, never by
 * the second.
 */
function namesId(candidate: Named, { idPart, idLetters }: Read, phrase: string): boolean {
  if (isSysPrefixed(phrase)) return candidate.id.toLowerCase().startsWith(phrase);
  return candidate.queryOnly !== true && phrase.length >= idLetters && idPart.includes(phrase);
}

/** A candidate offered, and why. */
interface Found {
  readonly candidate: PickerCandidate;
  readonly match: Match;
}

/** The candidates `query` offers, best first, a tie in its source's order (the sort is stable). */
function foundIn(candidates: readonly PickerCandidate[], query: NameQuery): Found[] {
  const found: Found[] = [];
  for (const candidate of candidates) {
    if (query.phrase === "" && candidate.queryOnly === true) continue;
    const match = matchCandidate(candidate, query);
    if (match !== null) found.push({ candidate, match });
  }
  return found.toSorted(
    (a, b) => RANK[a.match.rank] - RANK[b.match.rank] || a.match.spread - b.match.spread,
  );
}

/** What a row says under its name: the line of the body that answers the query, else the description. */
function saidUnder(
  { candidate, match }: Found,
  { words }: NameQuery,
): Pick<Extract<PickerRow, { kind: "item" }>, "hint" | "hintMatches"> {
  const { hint, body } = candidate;
  if (match.rank !== "body" || body === undefined) {
    return hint === undefined || hint === null ? {} : { hint };
  }
  const { name } = readOf(candidate);
  const missing = words.filter((word) => wordStartOf(name, word) < 0);
  // The line that says the most of what the name does not, the first of those.
  let best = { line: "", said: 0 };
  for (const line of body.split("\n")) {
    const said = wordStartsIn(foldName(line), missing).length;
    if (said > best.said) best = { line, said };
  }
  const matches = wordStartsIn(foldName(best.line), words);
  return { hint: best.line, hintMatches: rangesOfLabel(best.line, matches) };
}

/** The item rows of what was found, two of one name told apart by their place. */
function itemRows(
  found: readonly Found[],
  query: NameQuery,
  selected: ReadonlySet<string> | undefined,
): PickerRow[] {
  const named = new Map<string, number>();
  for (const { candidate } of found) {
    const { name } = readOf(candidate);
    named.set(name, (named.get(name) ?? 0) + 1);
  }
  return found.map((one) => {
    const { candidate, match } = one;
    const { id, label, glyph } = candidate;
    const shared = (named.get(readOf(candidate).name) ?? 0) > 1;
    const note = candidate.note ?? (shared ? candidate.place?.(id) : undefined);
    return {
      kind: "item",
      id,
      label,
      ...(glyph === undefined ? {} : { glyph }),
      ...(note === undefined ? {} : { note }),
      ...saidUnder(one, query),
      disabled: candidate.disabled === true,
      matches: rangesOfLabel(label, match.ranges),
      selected: selected?.has(id) === true,
    };
  });
}

/**
 * The rows a picker shows for a query: the candidates that match it, best
 * first; then the create row, when minting is allowed and nothing is named
 * exactly; then the guesses (`RANK`).
 */
export function pickerRows(
  candidates: readonly PickerCandidate[],
  {
    query,
    selected,
    canCreate = false,
    limit = Number.POSITIVE_INFINITY,
    leaveOut = () => false,
  }: PickerQuery,
): PickerRow[] {
  const asked = readQuery(query);
  const matching = foundIn(candidates, asked);
  const found = matching.filter(({ candidate }) => !leaveOut(candidate.id)).slice(0, limit);
  const rows = itemRows(found, asked, selected);
  const name = query.trim();
  if (!canCreate || name === "" || matching[0]?.match.rank === "exact") return rows;
  const firstGuess = found.findIndex(({ match }) => RANK[match.rank] > LAST_STRONG);
  return rows.toSpliced(firstGuess < 0 ? rows.length : firstGuess, 0, {
    kind: "create",
    id: CREATE_ROW_ID,
    name,
  });
}

/** How many letters before the match its excerpt keeps, at most. */
const LEAD_LETTERS = 16;

/**
 * Where the part of a name its row shows starts: the name's start, or, when
 * a row of `shown` letters would cut the match off, a word just before it.
 */
function excerptStart(label: string, matches: readonly MatchRange[], shown: number): number {
  const [from, to] = matches[0] ?? [0, 0];
  if (to <= shown || from <= LEAD_LETTERS) return 0;
  const lead = label.slice(from - LEAD_LETTERS, from);
  const space = lead.search(/\s/);
  return space < 0 ? from : from - LEAD_LETTERS + space + 1;
}

/** The DOM id of row `rowId` in the list `listId`: how the input that owns the query names its active row. */
export const pickerOptionId = (listId: string, rowId: string): string => `${listId}-${rowId}`;

/**
 * The part of a label its row shows, split into the runs a query matched and
 * the runs it did not, for the list to highlight. A match past the `shown`
 * letters a row shows is shown with the words around it, after an ellipsis.
 */
export function labelRuns(
  label: string,
  matches: readonly MatchRange[],
  shown: number,
): Array<{ text: string; matched: boolean; from: number }> {
  const out: Array<{ text: string; matched: boolean; from: number }> = [];
  let at = excerptStart(label, matches, shown);
  if (at > 0) out.push({ text: "…", matched: false, from: 0 });
  for (const [from, to] of matches) {
    if (from > at) out.push({ text: label.slice(at, from), matched: false, from: at });
    out.push({ text: label.slice(from, to), matched: true, from });
    at = to;
  }
  if (at < label.length) out.push({ text: label.slice(at), matched: false, from: at });
  return out;
}

/** What orders a picker's candidates before a query does. */
export interface CandidateOrder {
  /** A declared order (a field's own options, in outline order): it wins outright. */
  readonly declared?: readonly string[];
  /** Picked lately, most recent first. */
  readonly recent?: readonly string[];
  /** How many times each candidate is already used where this picker writes. */
  readonly uses?: ReadonlyMap<string, number>;
  /** When no order is declared, offer unused candidates only through search. */
  readonly emptyQuery?: "recent-or-used";
}

/**
 * Candidates in the order a picker offers them with nothing typed: a declared
 * order when there is one — an option list is curated, and reordering a
 * status list by use would scramble it — otherwise the recently picked
 * first, then the most used, then the source's own order. A query then ranks
 * by match (`pickerRows`), stable, so this order breaks its ties.
 */
export function orderCandidates(
  candidates: readonly PickerCandidate[],
  { declared, recent = [], uses, emptyQuery }: CandidateOrder,
): PickerCandidate[] {
  if (declared !== undefined) {
    const place = new Map(declared.map((id, i) => [id, i]));
    const at = (c: PickerCandidate) => place.get(c.id) ?? Number.POSITIVE_INFINITY;
    return candidates.toSorted((a, b) => at(a) - at(b));
  }
  const lately = new Map([...new Set(recent)].map((id, i) => [id, i]));
  const rank = (c: PickerCandidate) => lately.get(c.id) ?? Number.POSITIVE_INFINITY;
  const used = (c: PickerCandidate) => uses?.get(c.id) ?? 0;
  const others = candidates.filter((c) => !lately.has(c.id));
  const ordered = [
    ...candidates.filter((c) => lately.has(c.id)).toSorted((a, b) => rank(a) - rank(b)),
    ...(uses === undefined ? others : others.toSorted((a, b) => used(b) - used(a))),
  ];
  if (emptyQuery !== "recent-or-used") return ordered;
  return ordered.map((c) => (lately.has(c.id) || used(c) > 0 ? c : { ...c, queryOnly: true }));
}
