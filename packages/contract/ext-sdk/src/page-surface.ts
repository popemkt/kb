/**
 * Public type surface of `kb-ext-sdk/page`: what a repository extension's
 * page half (`.kb/extensions/<name>.page.tsx`) builds with. Its values are
 * the page's own host API, `@kb/ui-sdk`, which the page serves to the half
 * it imports (DESIGN-UI.md → Extension UI halves); these are the types of
 * the UI points the shell renders, restated for an author, as
 * `surface.ts` restates the plugin model. React's own types are React's.
 * `@kb/ui-sdk`'s `page-surface-bridge.test.ts` holds the restatement to the
 * values the page serves.
 */
import type * as effect from "effect";
import type {
  ComponentPropsWithoutRef,
  ComponentType,
  ForwardRefExoticComponent,
  FunctionComponent,
  ReactElement,
  ReactNode,
  RefAttributes,
} from "react";
import type {
  ActionReceipt,
  BackdropDirection,
  BackdropStrength,
  ContributionEntry,
  KnobValues,
  NodeId,
  PlainViewKey,
  PointKey,
  PointName,
  PluginContext,
  PluginError,
  PropValue,
  SeedBackdrop,
  ViewKey,
} from "./surface.ts";

/**
 * Where a host renders a view: filling the page's box, inline in the
 * outline's flow, as a compact read-only preview under a node's row, which
 * a view draws exactly when its key says so (`ViewKey.preview`), or as a
 * node's row itself, in place of its text while no one edits it, for the
 * nodes of a tag that names it (`tagRowViews`, `sys.f.view.row`).
 */
export type Placement = "page" | "inline" | "preview" | "row";

/** The placements a contribution lists itself: `preview` is its key's to say. */
export type ListedPlacement = Exclude<Placement, "preview">;

/**
 * The row a view at placement `row` draws: the node the row shows and its
 * text, all of the graph it is handed. `text` is that text drawn as the
 * outline draws it; pressing it edits the row there, so a view places it.
 */
export interface RowSubject {
  readonly id: string;
  /** The text as written: inline markdown, a reference as `[[id|label]]`. */
  readonly markdown: string;
  readonly text: ReactNode;
}

/** Where a host draws a view, with what it hands the view there: at `row`, the row it draws; elsewhere, no row. */
export type Drawn =
  | { readonly placement: "row"; readonly row: RowSubject }
  | { readonly placement: Exclude<Placement, "row">; readonly row?: undefined };

/** What a host guarantees a view: never a store. */
export type ViewHost = Drawn & {
  /** The view node the host draws the view from, when it draws one. */
  readonly viewNode?: string;
};

export interface ViewProps<P> {
  readonly params: P;
  readonly host: ViewHost;
}

/** A view as {@link ViewPoint} holds it, its params erased. */
export interface ProvidedView {
  readonly key: ViewKey<unknown>;
  readonly placements: readonly Placement[];
  readonly sample: unknown;
  readonly Component: FunctionComponent<ViewProps<never>>;
  readonly frame?: RouteFrame;
}

/** Every view the page can draw, by its key's id. */
export declare const ViewPoint: PointKey<ProvidedView>;

/** The {@link ViewPoint} contribution drawing `key`, under the key's local id. */
export declare function provideView<P>(
  key: PlainViewKey<P>,
  view: {
    readonly placements: readonly ListedPlacement[];
    /** The params the view contract mounts this view with. */
    readonly sample: P;
    readonly Component: FunctionComponent<ViewProps<P>>;
    /** How a page it is the whole of is framed where no route opens it; default `fixed`. */
    readonly frame?: RouteFrame;
  },
): ContributionEntry<ProvidedView>;

/**
 * How a page is framed inside its pane, under the shell's header, which is
 * drawn above every page whatever its frame: `scroll`, a scroll region
 * around it; `fixed`, a box of the pane's size; `full`, nothing, the page
 * fills the pane and frames itself (its own scrolling, its own toolbar).
 */
export type RouteFrame = "scroll" | "fixed" | "full";

/** A path resolved to a view and its params. */
export interface Route<P> {
  readonly view: ViewKey<P>;
  /** The params when this route owns the path, else `null`. */
  readonly match: (path: string) => P | null;
  readonly frame: (params: P) => RouteFrame;
  readonly pendingTitle: (params: P) => string;
  readonly Chrome?: ComponentType<{ readonly params: P }>;
  /** The path that opens this route's view with nothing chosen. */
  readonly entry?: string;
}

export interface MatchedRoute {
  readonly view: ViewKey<unknown>;
  readonly params: unknown;
}

export interface ResolvedRoute extends MatchedRoute {
  readonly frame: RouteFrame;
  readonly pendingTitle: string;
  readonly chrome: ReactElement | null;
}

/** A route as {@link RoutePoint} holds it. */
export interface ProvidedRoute {
  readonly view: ViewKey<unknown>;
  readonly resolve: (path: string) => ResolvedRoute | null;
  readonly frameOf: (params: unknown) => RouteFrame;
  readonly entry?: string;
}

export declare const RoutePoint: PointKey<ProvidedRoute>;

/** The {@link RoutePoint} contribution for `route`, under its view's local id. */
export declare function provideRoute<P>(route: Route<P>): ContributionEntry<ProvidedRoute>;

/** A section of the sidebar, beside every page. */
export interface SidebarSection {
  /** Lower first. */
  readonly order: number;
  readonly Component: ComponentType<{ readonly route: MatchedRoute | null }>;
  /** The node whose page it is the way to, where it is that alone: always there, so Recent need not list it. */
  readonly node?: string;
}

export declare const SidebarSectionPoint: PointKey<SidebarSection>;

export type IconWeight = "thin" | "light" | "regular" | "bold" | "fill" | "duotone";

export interface IconProps extends ComponentPropsWithoutRef<"svg">, RefAttributes<SVGSVGElement> {
  alt?: string;
  color?: string;
  size?: string | number;
  weight?: IconWeight;
  mirrored?: boolean;
}

/** An icon as the shell's icons are (Phosphor's). */
export type Icon = ForwardRefExoticComponent<IconProps>;

/** A tool window at the workspace's right edge, with a toggle in the header. */
export interface Dock {
  /** Lower first. */
  readonly order: number;
  readonly label: string;
  readonly icon: Icon;
  readonly Component: ComponentType<{ readonly onClose: () => void }>;
}

export declare const DockPoint: PointKey<Dock>;

/** Something mounted once for the whole page, beside every pane. */
export interface Overlay {
  /** Lower first. */
  readonly order: number;
  readonly Component: ComponentType;
}

export declare const OverlayPoint: PointKey<Overlay>;

/** Which node a command is about. */
export interface CommandTarget {
  readonly nodeId: string | null;
  readonly frameId: string | null;
}

/**
 * What a command is handed, as far as a page half reads it: the node it is
 * about. The rest of the page it reaches through the host API.
 */
export interface CommandContext {
  readonly target: CommandTarget;
}

/**
 * The node menu's groups, in the order it lists them: how the node itself
 * opens and shows, what it is and holds, where it opens, where it sits,
 * what marks it, how its views show it, and removing it.
 */
export type NodeMenuGroup = "lead" | "make" | "open" | "arrange" | "mark" | "view" | "remove";

/**
 * Where a command is offered. `global`: ⌘K, which lists the `sys.command`
 * node of the command's id, a node the family's seed declares, and so names
 * it. `node`: the node menu, about its row, in its `group`, then by `order`
 * (lower first), then in the order the commands were contributed.
 */
export type CommandMenu =
  | { readonly where: "global" }
  | { readonly where: "node"; readonly group: NodeMenuGroup; readonly order: number };

/** A command ⌘K offers by its `sys.command` node. */
export interface GlobalCommand {
  readonly id: string;
  readonly menu: { readonly where: "global" };
  /** Absent ⇒ always offered. */
  readonly when?: (ctx: CommandContext) => boolean;
  readonly run: (ctx: CommandContext) => void | Promise<void>;
}

/** A command of the node menu, which names itself. */
export interface NodeCommand {
  readonly id: string;
  readonly menu: { readonly where: "node"; readonly group: NodeMenuGroup; readonly order: number };
  readonly chrome: (ctx: CommandContext) => { readonly label: string; readonly icon: ReactNode };
  /** Absent ⇒ always offered. */
  readonly when?: (ctx: CommandContext) => boolean;
  readonly run: (ctx: CommandContext) => void | Promise<void>;
}

/** A command of the shell's ⌘K palette or its node menu. */
export type Command = GlobalCommand | NodeCommand;

export declare const CommandPoint: PointKey<Command>;

/**
 * An action as data: its id, and its input. It is about a row, so the
 * row's node is added to the input as `id`; a picker step's pick fills
 * each {@link PICKED} in it. kb calls it through the page's one invoke
 * path, under the guards every call meets, and tells a person when it fails.
 */
export interface ActionCall {
  readonly action: string;
  readonly input?: Readonly<Record<string, unknown>>;
}

/** Where a picker step's input takes the node the person picked. */
export interface Picked {
  readonly $: "picked";
}

/** The value a picker step's pick replaces, wherever it stands in the input. */
export declare const PICKED: Picked;

/** An icon a form names: one the shell's own rows draw. */
export type IconName =
  | "arrow-right"
  | "check"
  | "eye"
  | "hash"
  | "link"
  | "magnifying-glass"
  | "pin"
  | "plus"
  | "star"
  | "text"
  | "trash";

/**
 * The {@link CommandPoint} contribution for a node command written as
 * data, its T0 form: a label, an icon by name, where the node menu lists
 * it, a query node (by id) whose answer's first column holds the rows it is
 * offered on (absent, every row), and what it runs: an action about the
 * row, or a picker step to open, by its contribution's id. A group that is
 * not the menu's, or an icon kb does not name, throws where the plugin
 * applies.
 */
export declare function provideCommand(
  id: string,
  form: {
    readonly label: string;
    readonly icon?: IconName;
    readonly group: NodeMenuGroup;
    readonly order: number;
    readonly when?: string;
    readonly run: ActionCall | { readonly step: string };
  },
): ContributionEntry<Command>;

/** What a picker step offers: a node, by id, and the text that names it. */
export interface PickerCandidate {
  readonly id: string;
  readonly label: string;
}

/**
 * One picker step of the node palette, which a node command opens by its
 * contribution's id. As a page half writes it, it is handed the row the
 * palette is anchored to, and the node picked or named; the rest of the
 * page it reaches through the host API, as a command does.
 */
export interface PaletteStep {
  readonly label: string;
  readonly placeholder: string;
  readonly icon: ReactNode;
  /** Absent ⇒ nothing can be minted from the picker. */
  readonly createLabel?: (name: string) => string;
  readonly candidates: (graph: { readonly anchorId: string | null }) => PickerCandidate[];
  /** At most this many rows; absent, every match. */
  readonly limit?: number;
  readonly commit: (pick: {
    readonly targetNodeId: string;
    readonly pickedId: string;
    readonly creating: boolean;
    readonly name: string;
  }) => Promise<void>;
}

/**
 * The node palette's picker steps, by id: a point the shell declares, so a
 * plugin that contributes one names it in `uses` and reaches it with
 * `ctx.point(PaletteStepPoint)`.
 */
export declare const PaletteStepPoint: PointName<PaletteStep>;

/**
 * The {@link PaletteStepPoint} contribution for a picker step written as
 * data, its T0 form: the page runs the picker over the nodes a query node
 * (by id) answers in its first column, less the row itself, each named by
 * its text, and a pick calls `commit` about the row, the pick filling each
 * {@link PICKED} in its input.
 */
export declare function providePaletteStep(
  id: string,
  form: {
    readonly label: string;
    readonly placeholder: string;
    readonly icon?: IconName;
    readonly candidates: string;
    readonly limit?: number;
    readonly commit: ActionCall;
  },
): ContributionEntry<PaletteStep>;

/**
 * How a value slot is edited: a caret in its text, a calendar, a picker over
 * the field's allowed nodes, a toggle that flips it, or a swatch row that is
 * always shown and commits on a press.
 */
export type EditorMode = "caret" | "calendar" | "picker" | "toggle" | "swatch";

/** Raw input read as a value, or why it cannot be one. */
export type ParsedValue =
  | { readonly ok: true; readonly value: PropValue }
  | { readonly ok: false; readonly reason: string };

/** Where a value points: a node, a link, or a date, which leads where the page's date target says. */
export type FollowTarget =
  | { readonly kind: "node"; readonly id: string }
  | { readonly kind: "href"; readonly href: string }
  | { readonly kind: "date"; readonly date: string };

/** What one value of a field type is to the slot that holds it, as data. */
export interface ValueKindSpec {
  readonly editor: EditorMode;
  /** The value as its editor's text. */
  readonly text: (value: PropValue) => string;
  /** The editor's text as a value, or why it is not one. */
  readonly parse: (text: string) => ParsedValue;
  /** The slot shows its placeholder rather than the value. */
  readonly isBlank: (value: PropValue) => boolean;
  /** How a field's values sit together: stacked, or inline and wrapping. */
  readonly layout: "stack" | "inline";
  /** Where the value points, or null. */
  readonly follow: (value: PropValue) => FollowTarget | null;
}

/**
 * What a value kind's surface is handed by the slot that holds the value:
 * the slot owns every gesture, and the surface draws the value and, while
 * the slot edits, edits it. `onEnd` leaves the editor, committing what
 * `parse` read; without one, nothing changed.
 */
export interface ValueSurfaceProps {
  /** The stored value, or the type's empty value when the slot holds none. */
  readonly value: PropValue;
  /** The slot shows its placeholder rather than the value. */
  readonly blank: boolean;
  /** The slot's editor is open. */
  readonly editing: boolean;
  readonly spec: ValueKindSpec;
  /** The field the value belongs to. */
  readonly fieldId: string;
  /**
   * The field as a whole: `holder` is the node that holds its values, which
   * a surface reads the rest of that node from, or null for a value no node
   * holds (a query's slot); `readOnly` says it may not be written where it
   * is drawn, so a surface with controls of its own draws them inert.
   */
  readonly field: { readonly holder: string | null; readonly readOnly: boolean };
  /** What an empty value says while it waits. */
  readonly placeholder?: string;
  readonly onEnd: (parsed?: ParsedValue, text?: string) => void;
}

/** What a field type contributes: its option node, its row of data, its glyph and its surface. */
export interface FieldTypeKind {
  /** The type's option node, a child of `sys.f.fieldType`. */
  readonly type: NodeId;
  readonly spec: ValueKindSpec;
  readonly icon: Icon;
  readonly Surface: FunctionComponent<ValueSurfaceProps>;
}

/** Field types' value kinds, by the type's option node. */
export declare const ValueKindPoint: PointKey<FieldTypeKind>;

/**
 * The {@link ValueKindPoint} contribution for the field type a declaration
 * declares as `id` among `FIELD_TYPE_OPTIONS` (`<name>.<local id>`): its
 * glyph by name, its row of data and its surface. An icon kb does not name
 * throws where the plugin applies.
 */
export declare function provideValueKind(
  id: string,
  form: {
    readonly icon: IconName;
    readonly spec: ValueKindSpec;
    readonly Surface: FunctionComponent<ValueSurfaceProps>;
  },
): ContributionEntry<FieldTypeKind>;

/** How data came into a row's text. */
export type IngestGesture = "paste" | "drop";

/** Which gestures a paste or drop handler takes, as data: the gesture, the data's types, and a test of its text. */
export interface IngestMatch {
  readonly gestures: readonly IngestGesture[];
  /** The data carries one of these types (`text/plain`, `Files`). */
  readonly types: readonly string[];
  /** Its `text/plain` matches this regular expression's source (read with the `u` flag), when given. */
  readonly pattern?: string;
}

/** What a paste or a drop carries. */
export interface Ingested {
  readonly gesture: IngestGesture;
  readonly types: readonly string[];
  /** Its `text/plain`; empty when it has none. */
  readonly text: string;
  /** The data of each other type it carries as a string (`text/html`, kb's own flavours), keyed by type. */
  readonly data: Readonly<Record<string, string>>;
  readonly files: readonly File[];
}

/** The row a gesture lands on: the node its text is, and that text. */
export interface IngestSite {
  readonly nodeId: string;
  readonly text: string;
}

/** The outline formats kb reads and writes (DESIGN.md → Outline formats), by id. */
export type OutlineFormatId = "md" | "plain" | "html" | "tana" | "logseq" | "json";

/**
 * What a claimed gesture makes, which kb writes at the row: a tree of nodes,
 * as text in an outline format, with that format, added after it in one
 * transaction; a file, kept as an asset and linked from its text; or text,
 * put in at the caret the way typing is.
 */
export type IngestOutcome =
  | { readonly tree: string; readonly format: OutlineFormatId }
  | { readonly attach: File }
  | { readonly text: string };

/**
 * A row's paste and drop handler. The outline declares their point,
 * `outline.ingest`, so a plugin that contributes one names it in `uses` and
 * reaches it with `ctx.point<IngestHandler>("outline.ingest")`. By
 * priority, each whose match holds is asked what the gesture makes, and the
 * first to make something claims it. kb's last handler takes any paste as
 * text; a drop every one declines is the browser's.
 */
export interface IngestHandler {
  readonly match: IngestMatch;
  /** Higher claims first; kb's own sit at 0, and a tie goes to the first contributed. */
  readonly priority: number;
  /**
   * What the gesture makes at `site`, or null to decline it, so the next
   * handler is asked. It answers at once, while the gesture's event runs.
   */
  readonly ingest: (ingested: Ingested, site: IngestSite) => IngestOutcome | null;
}

/**
 * The `outline.ingest` contribution for a handler whose transform is
 * text in, outline out: what it makes is the nodes its outline says
 * (kb's outline paste, DESIGN.md → Outline paste), which kb adds after the
 * row through `node.addTree`. A pattern that is no regular expression
 * throws where the plugin applies.
 */
export declare function provideIngest(
  id: string,
  form: {
    readonly match: IngestMatch;
    readonly priority: number;
    /** The gesture's text as outline paste text, or null to decline it: the next handler is asked. */
    readonly transform: (text: string) => string | null;
  },
): ContributionEntry<IngestHandler>;

/**
 * A key as a binding states it: a key name as `KeyboardEvent.key` names
 * it (or several, or a test of the name), or its place as
 * `KeyboardEvent.code` names it (`Numpad7`), and the modifiers it asks
 * about. A modifier left out is not asked about. `mod` is ⌘ or Ctrl. A
 * chord by place is asked before one by character.
 */
export interface Chord {
  key?: string | readonly string[] | ((key: string) => boolean);
  physicalKey?: string;
  mod?: boolean;
  meta?: boolean;
  ctrl?: boolean;
  shift?: boolean;
  alt?: boolean;
}

/**
 * Where a key means something, by the id its owner contributes it under:
 * the page itself (`core.page`), offered every key wherever focus is,
 * before anything else is; or a context a plugin contributes, such as the
 * outline's row being edited (`outline.editing`) or its selection
 * (`outline.selection`, a row selected, none edited), or the canvas at
 * rest, in a modal transform, or presenting its frames (`canvas.rest`,
 * `canvas.transform`, `canvas.present`). A binding naming a context no
 * plugin contributes holds no key, and the person is told it was refused.
 */
export type KeyContextId = string;

/**
 * What a key runs: one of its context's intents by name (`core.page`:
 * `palette`; `outline.editing`: `split`, `indent`, `move-up`, `line-down`,
 * …; `outline.selection`: `up`, `move-down`, `create-after`, `zoom`, …;
 * `canvas.rest`: `tool.draw`, `copy`, `nudge`, `align.left`, …); an
 * action through the page's invoke path, with the row's node as its input's
 * `id`; or a command by id, as ⌘K runs it, about the row's node (on
 * `core.page`, about what ⌘K's commands are about: the selected row, else
 * the zoomed node).
 */
export type KeyRun = { readonly intent: string } | ActionCall | { readonly command: string };

/** A key in a context, and what it runs; the binding whose held chord it takes, if any. */
export interface Keybinding {
  readonly context: string;
  readonly chord: Chord;
  readonly run: KeyRun;
  readonly replaces?: string;
}

/**
 * Every key of every context. One binding per chord per context: the
 * context's owner's own are held first (`core.page.palette`,
 * `outline.editing.split`, `outline.selection.up`,
 * `canvas.rest.tool.draw`, …). A binding over a held
 * chord is refused, and the person told why, unless it names the holder in
 * `replaces`; it then takes exactly its own chord, and the holder keeps the
 * rest. A `core.page` key holds ⌘ or Ctrl, may not take a chord the outline
 * binds in its own contexts, and holds its chord in every one of them.
 * `Escape`, ⌘Z, ⌘⇧Z and ⌘K are never a binding's.
 */
export declare const KeybindingPoint: PointKey<Keybinding>;

/**
 * The {@link KeybindingPoint} contribution for a binding written as data:
 * its chord as text, modifiers then the key, joined by `-` (`Alt-ArrowUp`,
 * `Mod-Shift-k`), exact, so a modifier it does not name must be up. `Mod`
 * is ⌘ or Ctrl; a letter matches in either case, Shift being its flag.
 */
export declare function provideKeybinding(
  id: string,
  binding: {
    readonly context: KeyContextId;
    readonly chord: string;
    readonly run: KeyRun;
    readonly replaces?: string;
  },
): ContributionEntry<Keybinding>;

/** A declared thing's key: the id its option node is named by, and its label. */
export interface SeedOption {
  readonly id: string;
  readonly label: string;
}

/**
 * A design system: one complete set of layer-1 values, as a stylesheet. It
 * says its inks as `--ink-foreground`, `--ink-muted`, `--ink-faint` and
 * `--ink-mark`: the page works `--foreground` and the rest out from them, by
 * the text contrast a person chose, and a sheet that sets those itself keeps
 * them at every level.
 */
export interface DesignSystem {
  readonly key: SeedOption;
  readonly stylesheet: string;
}

export declare const DesignSystemPoint: PointKey<DesignSystem>;

/** The design system its family declares as `key`, as its page half contributes it. */
export declare function provideDesignSystem(
  key: SeedOption,
  system: { readonly stylesheet: string },
): ContributionEntry<DesignSystem>;

/**
 * How far across the page a backdrop's frame reaches: centred under the
 * head's content and at most `maxWidth` wide, or across the whole scroll
 * region behind it.
 */
export type BackdropSpan =
  | { readonly reach: "content"; readonly maxWidth: number }
  | { readonly reach: "region" };

/**
 * How a page head frames a backdrop: the breathing room it reserves above
 * the head's content, its frame's height, span and vertical offset, the
 * directions it can face (none, when it has no direction), and how opaque
 * it is at each strength.
 */
export interface BackdropPresentation {
  readonly space: number;
  readonly height: number;
  readonly span: BackdropSpan;
  readonly offset: number;
  readonly directions: readonly BackdropDirection[];
  readonly opacity: Readonly<Record<BackdropStrength, number>>;
}

/** What a backdrop may spend drawing one frame, in ms: of the GPU's time, or the main thread's. */
export interface BackdropBudget {
  readonly frameMs: number;
}

/**
 * The page head's frame budget, by what draws a backdrop: 6 ms of the
 * GPU's time for a GPU scene, 2 ms of the main thread for a canvas scene,
 * 1 ms for one the page's CSS draws. A contribution names the one that
 * applies, or less, never more.
 */
export declare const BACKDROP_BUDGETS: {
  readonly gpu: { readonly frameMs: 6 };
  readonly canvas: { readonly frameMs: 2 };
  readonly dom: { readonly frameMs: 1 };
};

/** What has happened on the page, counted since it loaded. */
export interface PageEvents {
  /** Changes made elsewhere it has been shown. */
  readonly arrivals: number;
  /** Errors it has told the owner of. */
  readonly errors: number;
  /** Turns the sidebar's agent has finished with an answer. */
  readonly turns: number;
}

/**
 * What the owner is doing on the page: whether a node's text is being
 * edited, how many writes the graph has taken, and what has happened. A
 * backdrop compares a count with the one it last saw.
 */
export interface PageActivity extends PageEvents {
  readonly editing: boolean;
  readonly writes: number;
}

/** The pointer over a backdrop's own frame, polled in its own loop. */
export interface PointerSource {
  /** Where the pointer is, in CSS pixels from the frame's corner; null when it is not over it. */
  readonly now: () => { readonly x: number; readonly y: number } | null;
}

/**
 * What a page head hands the backdrop it shows: what every backdrop is
 * handed. The node it shows is declared by its id, which is what a
 * backdrop that answers navigation reads.
 */
// GAP [[01M6WVFMGB5PP2AANF0E5R921V]] a trusted backdrop has the page's power; these types confine nothing
export interface BackdropProps {
  /** The head's colour: the shown node's tag colour, else the accent. */
  readonly color: string;
  /** The node the head shows, when it shows one. */
  readonly node: { readonly id: string } | undefined;
  readonly strength: BackdropStrength;
  readonly direction: BackdropDirection;
  /** The file of kb's assets naming art to draw in place of its own; null, its own. */
  readonly art: string | null;
  /** The variant it shows, by local id; null for a backdrop with none. */
  readonly variant: string | null;
  /** The presentation's opacity at `strength`. */
  readonly opacity: number;
  /** Its knobs' values, by id: each knob's default where nothing sets it. */
  readonly knobs: KnobValues;
  /** What it may spend a frame. */
  readonly budget: BackdropBudget;
  /** What the owner is doing on the page now. */
  readonly activity: PageActivity;
  readonly pointer: PointerSource;
}

/**
 * A page-head backdrop: its key (the backdrop its declaration names), how
 * a head frames it, what it may spend a frame, and its scene, the
 * component the slot draws wherever it is shown (a head, a card, the
 * studio).
 */
/**
 * What a backdrop can be seen to answer: the pointer over its frame, a
 * move to another page, or one of the things its activity says the owner
 * does (`PageActivity`: typing in a node is `editing`).
 */
export type BackdropCue = "pointer" | "navigation" | keyof PageActivity;

/** One thing a backdrop does when its cue moves, said in a line ("ripples follow the cursor"). */
export interface BackdropInteraction {
  readonly cue: BackdropCue;
  readonly does: string;
}

export interface Backdrop {
  readonly key: SeedBackdrop;
  readonly presentation: BackdropPresentation;
  readonly budget: BackdropBudget;
  /** What it answers, as Backdrop Studio lists them and lets a person try them; none, for one that answers nothing. */
  readonly interactions: readonly BackdropInteraction[];
  /** A function component: what the slot hands it may be more than its props declare. */
  readonly Component: FunctionComponent<BackdropProps>;
}

/** Every backdrop a page head can show. */
export declare const BackdropPoint: PointKey<Backdrop>;

/**
 * The backdrop its family declares as `key`, as its page half contributes
 * it: under the key's local id, so it answers to the declared id.
 */
export declare function provideBackdrop(
  key: SeedBackdrop,
  backdrop: Omit<Backdrop, "key">,
): ContributionEntry<Backdrop>;

/**
 * What one recorded cost measures: the main thread's time drawing the
 * frame, the GPU's, or the interval since the last frame.
 */
export type FrameCost = "frame" | "gpu" | "interval";

/** A backdrop's frames held to its budget, and the detail it draws at. */
export interface FrameMeter {
  /** 1 at full detail, down to the floor while frames run over budget. */
  readonly quality: () => number;
  /** Record one frame's cost in ms (`frame` unless it says): true when quality just stepped down. */
  readonly record: (ms: number, cost?: FrameCost) => boolean;
}

export interface FrameMeterOptions {
  /** The lowest quality it steps down to (by default 0.45). */
  readonly floor?: number;
}

/**
 * Meter `canvas`'s frames against `budget`, as every metered backdrop is:
 * over budget for long enough, quality steps down, and the canvas carries
 * what was measured, which Backdrop Studio's readout reads.
 */
export declare function meterFrames(
  canvas: HTMLCanvasElement,
  budget: BackdropBudget,
  options?: FrameMeterOptions,
): FrameMeter;

/**
 * Mark the box an extension draws its declared points' contributions in:
 * spread it on that element, and the atlas numbers the box on the page.
 */
export declare function pointMark(
  ...points: readonly { readonly name: string }[]
): Readonly<Record<string, string>>;

/** Whether the owner asks for reduced motion: a backdrop then draws one still frame. */
export declare function useReducedMotion(): boolean;

/** A node as a page half reads it: what it says, where it sits, its tags and its fields' values, by id. */
export interface PageNode {
  readonly id: string;
  readonly text: string;
  /** The node it is a child of; null for one at the top. */
  readonly parent: string | null;
  readonly children: readonly string[];
  /** Its tags' node ids. */
  readonly tags: readonly string[];
  /** Its fields' values, by the field's node id. */
  readonly props: Readonly<Record<NodeId, readonly PropValue[]>>;
}

/**
 * The node `id` of the graph the page runs on, read again as it changes
 * (a hook): undefined for no id, or no such node.
 */
export declare function useNode(id: string | undefined): PageNode | undefined;

/** A query's rows, or why there are none. */
export interface QueryRows {
  readonly rows: unknown[][] | null;
  readonly error: string | null;
  /** The run took longer than its budget: `error` says so, and no number of rows is known. */
  readonly overBudget: boolean;
}

/**
 * The rows the Datalog query `edn` answers over the graph the page runs
 * on, kept live while mounted (a hook): null rows and no error while
 * unanswered. Name nodes by id in it (`[?t :node/id "<id>"]`), never by
 * text, so a rename changes nothing it means.
 */
export declare function useQuery(edn: string | null): QueryRows;

/** What {@link NodeTags} draws: one node's own tag pills, by its id. */
export interface NodeTagsProps {
  readonly nodeId: string;
}

/**
 * Draw a node's own tags with kb's shared tag pill: click opens the tag,
 * Shift-click opens beside, ⌘/Ctrl-click reveals in place, and removal follows
 * kb's own lock, virtuality and system-write rules. Takes only the node's id so
 * an extension cannot alter pill behaviour or offer a removal kb would refuse.
 * Renders nothing when the node does not exist or has no tags.
 */
export declare function NodeTags(props: NodeTagsProps): ReactNode;

/**
 * Invoke the action `id` (core's, or `ext.<name>.<id>`) with `input`
 * through the page's one invoke path, as the person whose page it is,
 * under the guards every call meets: its receipt, a refusal being a
 * failed one.
 */
export declare function invokeAction(
  id: string,
  input?: Readonly<Record<string, unknown>>,
): Promise<ActionReceipt>;

/**
 * Whether the action `id` is available to the person's calls from this
 * page (a hook): offered by the server the page runs on, admitting a
 * person, and not denied. Null while no server has answered. Ask it
 * before calling an action only some hosts offer (`ext.agent.complete`),
 * to show its absence rather than fail by name; an available action may
 * still refuse a call.
 */
export declare function useActionAvailable(id: string): boolean | null;

/** One field row, with checked host writes and no dependency on the owning extension's code. */
export interface FieldRowProps {
  readonly nodeId: string;
  readonly fieldId: string;
  readonly label: string;
  readonly values: PropValue[];
  readonly valueOnly?: boolean;
  readonly fieldType:
    | "text"
    | "number"
    | "date"
    | "time"
    | "instant"
    | "url"
    | "checkbox"
    | "ref"
    | "secret";
  readonly readOnly: boolean;
  readonly parse: (text: string) => { ok: true; value: PropValue } | { ok: false; reason: string };
  readonly update: (value: PropValue, previous?: PropValue) => Promise<void>;
  readonly remove: (value?: PropValue) => Promise<void>;
}

/** Requires the trusted manifest to declare replacement of ui.field-editor. */
export declare function provideFieldEditor(
  ctx: PluginContext,
  Component: ComponentType<FieldRowProps>,
): effect.Effect.Effect<void, PluginError>;

/**
 * Where a page that loads at the root opens: the id of the node to open, or
 * null to stay home. A rejection, or no answer within about 4 s, keeps the
 * page home and tells the person why ("Stayed home: …"). The page asks it
 * once per load, before it first draws the workspace, and never while a
 * link names another place.
 */
export type Landing = () => Promise<string | null>;

/** Requires the trusted manifest to declare replacement of ui.landing. */
export declare function provideLanding(
  ctx: PluginContext,
  landing: Landing,
): effect.Effect.Effect<void, PluginError>;
