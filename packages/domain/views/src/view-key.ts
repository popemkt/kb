/**
 * What a view is as data: its key. Nothing here knows the plugin kernel,
 * React or a store, so the UI that draws a view and the server that lists,
 * validates and renders it hold the one same key. How a view is contributed
 * and drawn is the UI's (`@kb/ui`'s `lib/plugins.ts`); the contract of both is
 * stated once, in DESIGN-UI.md → UI points: routes and views.
 */
import { Result, Schema, SchemaIssue } from "effect";
import {
  viewOptionId,
  type NodeId,
  type NodeProps,
  type PreviewKind,
  type PropValue,
  type ViewFamily,
} from "@kb/model";

/**
 * A view's name and the params it renders from. Made once, in this package,
 * and compared by identity, like `Service`/`Point` keys: a key
 * spelled alike but created elsewhere is a different key.
 */
export interface ViewKey<P> {
  readonly kind: "view";
  /** `<namespace>.<local id>`: the namespace of what draws it (a UI plugin, or the server's render layer for docs), then the view's id. */
  readonly id: `${string}.${string}`;
  /**
   * What the view is called: its option node's text under `sys.views`, which
   * the seed derives from this key, and what a picker or a pane title names
   * it by.
   */
  readonly label: string;
  /** The seeded command that switches a frame to this view, when it has one. */
  readonly command?: string;
  /**
   * What a legal `P` is: the view's settings, as an Effect `Schema`. It is the
   * one statement of them — a host decodes stored config through it, a picker
   * asks it which settings the view reads, and the contract decodes the
   * view's `sample` with it. It also carries `P` for the compiler.
   */
  readonly params: Schema.Decoder<P>;
  /**
   * The family of views a host chooses between by config, when the view is
   * one of them (`graph.renderer`, `outline.frame`): the discriminant a
   * family's key extends `ViewKey` under. A view no host picks has none. Its
   * option node carries the family's node (`sys.f.view.family`), which the
   * seed derives from this key too.
   */
  readonly family?: ViewFamily;
  /**
   * The option node that names this view in data (`sys.view.<id>`), which a
   * view node's `sys.f.view` refers to. Derived from the id, so a key and the
   * store name one view one way.
   */
  readonly option: string;
  /**
   * How the view's settings are stored on a view node: read from its props
   * into what `params` decodes, and written back from params to props.
   */
  readonly config: ViewConfigCodec<P>;
  /**
   * The page a view of this key is shown on, when that is another view's: a
   * frame view lays a frame's rows out inside the outline, so its page is
   * the outline at the frame; a graph renderer draws inside the graph page.
   * Null, or no `page`, means the view is its own page. The key's family
   * states it, so whatever opens a node (`resolveNodeView`) names no view.
   */
  readonly page?: (shown: ShownFor) => ViewPage | null;
  /**
   * The events the view tells code run for it (`kb/event` types, DESIGN.md
   * → Sandbox): a code view's gestures and graph changes, a canvas's
   * selection and changes. Code run for the view hears these and no others.
   */
  readonly events: readonly string[];
  /**
   * What preview the view draws of a node it opens, which the editor shows
   * under the node's row when a tag opens the node in this view (DESIGN.md
   * → View nodes → a tag's view sets how its nodes show): `still`, a
   * compact picture that pressing opens; `live`, the view's own controls,
   * acting in place; null, none. The one statement of it: the seed derives
   * the view's preview settings from it, a page contribution of the view
   * offers placement `preview` because of it, and the row's host draws
   * the preview's box by its kind.
   */
  readonly preview: PreviewKind | null;
  /**
   * The seeded nodes, any family's, that open in this view while they name
   * no view of their own (DESIGN.md → View nodes), by id, each with what a
   * view node would hold to show it that way. It is said here and stored
   * nowhere, so every reader of a node's view has it from the views its host
   * provides, and has none of it while the view's family is off.
   */
  readonly defaultFor: Readonly<Record<NodeId, NodeProps>>;
}

/**
 * What a key declares beyond its settings: the events it tells code run for
 * it (`ViewKey.events`), what preview it draws (`ViewKey.preview`), and the
 * nodes that open in it (`ViewKey.defaultFor`).
 */
export interface ViewDeclares {
  readonly events?: readonly string[];
  readonly preview?: PreviewKind;
  readonly defaultFor?: ViewKey<unknown>["defaultFor"];
}

/**
 * What a view is shown for: the node it is shown for (`host`, null for none)
 * and the view node it draws (`viewNode`, null when it is shown as a view
 * type, from no view node).
 */
export interface ShownFor {
  readonly host: NodeId | null;
  readonly viewNode: NodeId | null;
}

/** A view as a page shows it: its key, and the input its params decode from. */
export interface ViewPage {
  readonly key: ViewKey<unknown>;
  readonly input: unknown;
}

/** Where a config reader sends a stored prop it had to ignore. */
export type ConfigReport = (warning: string) => void;

/** A report that goes nowhere: for a read whose warnings another read already tells. */
export const ignoreReport: ConfigReport = () => {};

/**
 * How a key stores its params on a view node (`ViewKey.config`).
 *
 * `read` takes a node's props, and the node the view is shown for (`host`,
 * null when there is none), into the input its params decode from. A prop it
 * cannot read is reported, never thrown: where the report goes is the
 * caller's to decide (the UI logs it).
 *
 * `write` is the inverse: the props a view node holds `params` as. What a
 * view stores, `read` reads back as the same params; a setting it does not
 * store (one its host or its route supplies) is written as nothing, and
 * reads back as whatever the node it is shown for gives. `viewNodeFor` holds
 * a proposal to that round trip.
 */
export interface ViewConfigCodec<P> {
  read(props: NodeProps, host: string | null, report: ConfigReport): unknown;
  write(params: P): Record<NodeId, PropValue[]>;
}

/** The params a key's view renders from. */
export type ParamsOf<K> = K extends ViewKey<infer P> ? P : never;

/** The params of a view that renders from nothing but the store (the outline, a list). */
export const NoParams = Schema.Struct({});
export type NoParams = typeof NoParams.Type;

/** A key that belongs to no family: a view no host picks between (a page, an embed). */
export type PlainViewKey<P> = ViewKey<P> & { readonly family?: undefined };

/** A view whose settings nothing stores: it reads no props and writes none. */
const STORES_NOTHING: ViewConfigCodec<never> = { read: () => ({}), write: () => ({}) };

export function viewKey<P>(
  id: `${string}.${string}`,
  label: string,
  params: Schema.Decoder<P>,
  config: ViewConfigCodec<P> = STORES_NOTHING,
  declares: ViewDeclares = {},
): PlainViewKey<P> {
  const { events = [], preview = null, defaultFor = {} } = declares;
  const option = viewOptionId(id);
  return { kind: "view", id, label, params, option, config, events, preview, defaultFor };
}

/**
 * The local id a contribution under `key` takes: the key's id past its
 * namespace. It is also the name a view goes by in config stored as text
 * (`sys.f.view.mode`, `lens.renderer`), so that name resolves to the key.
 */
export function localIdOf(key: ViewKey<unknown>): string {
  return key.id.slice(key.id.indexOf(".") + 1);
}

/**
 * `input` read as `key`'s params: how a host turns stored config into the
 * `P` it renders the view with. Only the settings the key declares are kept,
 * and every issue it cannot read is the failure's message, one line each
 * ({@link paramsIssues}, {@link issueText}).
 */
export function paramsFrom<P>(key: ViewKey<P>, input: unknown): Result.Result<P, string> {
  return Result.mapError(paramsIssues(key, input), (issues) => issues.map(issueText).join("; "));
}

/** One thing wrong with a view's params: where (a path into them) and what. */
export interface ViewIssue {
  readonly path: readonly string[];
  readonly message: string;
}

const STANDARD_ISSUES = SchemaIssue.makeFormatterStandardSchemaV1();

/**
 * `input` read as `key`'s params, or every issue that stops it, each at its
 * path. `strict` refuses a setting the view does not declare, which a host
 * reading stored config ignores (`paramsFrom`) but a caller proposing params
 * has to be told about.
 */
export function paramsIssues<P>(
  key: ViewKey<P>,
  input: unknown,
  strict = false,
): Result.Result<P, readonly ViewIssue[]> {
  const decoded = Schema.decodeUnknownResult(key.params, {
    onExcessProperty: strict ? "error" : "ignore",
    errors: "all",
  })(input);
  if (Result.isSuccess(decoded)) return Result.succeed(decoded.success);
  return Result.fail(
    STANDARD_ISSUES(decoded.failure.issue).issues.map((issue) => ({
      path: (issue.path ?? []).map((segment) =>
        String(typeof segment === "object" ? segment.key : segment),
      ),
      message: issue.message,
    })),
  );
}

/** An issue as one line: its path, then what is wrong there. */
export function issueText(issue: ViewIssue): string {
  return issue.path.length === 0 ? issue.message : `${issue.path.join(".")}: ${issue.message}`;
}

/**
 * The params `key` renders from when shown from stored `props` for `host`:
 * read through the key's `config`, then decoded by its `params`.
 */
export function paramsFromProps<P>(
  key: ViewKey<P>,
  props: NodeProps,
  host: string | null,
  report: ConfigReport,
): Result.Result<P, string> {
  return paramsFrom(key, key.config.read(props, host, report));
}
