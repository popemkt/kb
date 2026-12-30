/**
 * A `BrowserHost` for a UI half's tests (DESIGN-UI.md → Extension UI halves).
 * A half reaches the page only through its host, so its tests hold it to
 * that port, not to the shell: the shell's own host is held to the shell's
 * stores by `@kb/ui`'s tests.
 *
 * It keeps the little a port promises: a graph the test sets, one active
 * node with the caret placement addressed to it, and the pane reports views
 * make. Every other gesture is inert, every write makes nothing, every call
 * answers that this host makes none, and a test replaces any member it
 * watches.
 */
import { BUNDLED_RULES } from "@kb/bundled";
import { definePlugin, type Plugin } from "@kb/plugin";
import {
  appearanceOf,
  type BrowserHost,
  BrowserHostService,
  type CaretIntent,
  type NodeMap,
  type OutlineNode,
  type PageGraphState,
  type DocumentWrite,
  type PageWrites,
  type PaneCarryOut,
  type PaneReport,
  type Prefs,
  QUIET_ACTIVITY,
  refLookOf,
  type SchemaIndex,
  schemaOfGraph,
  WORKSPACE_ROOT_ID,
  MAIN_PANE,
} from "@kb/ui-sdk";

/** No view toolbar shown or hidden by hand. */
const NO_TOOLBARS = {};

/** One pane's report, as a view last made it. */
export interface HeldReport {
  readonly pane: string;
  readonly report: PaneReport;
  readonly carryOut: PaneCarryOut;
}

/** The node being edited, in the one instance it is edited in. */
export interface ActiveNode {
  readonly nodeId: string;
  readonly instanceKey: string | undefined;
}

export interface TestBrowserHost extends BrowserHost {
  /** Make `nodes` the graph; whoever subscribed hears it. */
  readonly setNodes: (nodes: Iterable<OutlineNode>) => void;
  /** The node being edited, if any. */
  readonly active: () => ActiveNode | null;
  /** The pane reports held now, one per pane. */
  readonly reports: () => readonly HeldReport[];
}

type ActionReceipt = Awaited<ReturnType<BrowserHost["invoke"]>>;
type WireNode = ReturnType<BrowserHost["wireNodes"]>[number];

/**
 * The reads a hook takes a snapshot of answer the same value until it
 * changes, as `useSyncExternalStore` requires.
 */
const LIGHT = appearanceOf("kb", false, "standard");
const NO_WIRE: WireNode[] = [];
const PREFS: Prefs = {
  theme: "light",
  width: "centered",
  sidebarOpen: true,
  settingsFolds: {},
};
/** The graph state this host stands at: home, unscoped, with no replica of its own. */
const AT_HOME: PageGraphState = {
  wireNodes: NO_WIRE,
  index: null,
  queries: null,
  rootNodeId: WORKSPACE_ROOT_ID,
  homeRootId: WORKSPACE_ROOT_ID,
  ontologyId: null,
  ontologyMembers: null,
};
const NO_IDS: ReadonlySet<string> = new Set();

/** What a call to this host answers: it makes none. */
const noCall = (id: string): Promise<ActionReceipt> =>
  Promise.resolve({
    status: "failed",
    id,
    code: "not_found",
    message: "this test host makes no calls",
  });

/** What a write to this host answers: it makes none, and a write that names what it made names nothing. */
const done = (): Promise<void> => Promise.resolve();
const refused = (): Promise<boolean> => Promise.resolve(false);
const none = (): Promise<string | null> => Promise.resolve(null);

/**
 * A stand-in has no connection to lose, so its readings are asked again only
 * as its manifest is. As on the page, only the latest asking is published.
 */
const readingOf =
  (host: () => BrowserHost): BrowserHost["serverReading"] =>
  (read, publish) => {
    let asked = 0;
    const ask = async () => {
      const mine = ++asked;
      const answer = await read();
      if (mine === asked) publish(answer);
    };
    return { ask, follow: () => host().subscribeManifest(() => void ask()) };
  };

const INERT_WRITES: PageWrites = {
  writeAction: refused,
  updateNodeContent: done,
  writeDocument: refused,
  setNodeText: refused,
  addTagField: done,
  removeTagField: done,
  setTagColor: done,
  setFieldType: done,
  addFieldTargetTag: done,
  removeFieldTargetTag: done,
  setFieldTargetQuery: done,
  splitNode: none,
  deleteNode: refused,
  restoreNode: refused,
  readyPlace: () => Promise.resolve(true),
  consumeDraft: refused,
  mergeNextIntoThis: done,
  mergeWithPrevious: done,
  indentNodes: done,
  outdentNodes: done,
  moveNodesUp: done,
  moveNodesDown: done,
  // This host moves nothing.
  moveNodes: () => Promise.resolve(null),
  // A gesture's writes are this host's: it makes none of them, so the gesture runs as it is.
  together: (gesture) => gesture(INERT_WRITES),
  proposeView: () => Promise.resolve({ refused: "this test host makes no views" }),
  updateProp: done,
  initializeProp: done,
  removeProp: done,
  addTag: done,
  removeTag: done,
  ontologyAddInclude: done,
  ontologyRemoveInclude: done,
  ontologyAddMember: done,
  ontologyRemoveMember: done,
  ontologyExclude: done,
  ontologyUnexclude: done,
  ontologyRemoveExtends: done,
  ontologySetQuery: done,
  ontologySetClosure: done,
  makeDefaultView: done,
  setFrameView: done,
  replaceField: done,
  toggleViewSort: done,
  setColumnWidth: done,
  setFrameSetting: done,
  addViewFilter: done,
  removeViewFilter: done,
  moveToGroup: done,
  captureNode: refused,
  addChildNode: refused,
  history: () => ({ undo: [], redo: [] }),
  undo: refused,
  redo: refused,
  makeSupertag: refused,
  togglePins: refused,
  toggleChecks: refused,
  attachFileToNode: refused,
  addTree: () => Promise.reject(new Error("the test host adds no tree")),
  ontologyAddExtends: refused,
  createEmptyNode: none,
  createEmptyNodeBefore: none,
  addMatchingNode: () => Promise.resolve(null),
  createRefTarget: none,
  defineField: none,
  defineTag: none,
  uploadAsset: none,
  newQueryNode: none,
  defineOntology: none,
};

/**
 * `node` as a document write leaves it, the one write a host makes, since an
 * editor reads its document back; null when the write is refused.
 */
function documentWritten(
  node: OutlineNode | undefined,
  { fieldId, from, to }: DocumentWrite,
): OutlineNode | null {
  const values = node?.props[fieldId] ?? [];
  if (node === undefined || JSON.stringify(values) !== JSON.stringify(from)) return null;
  return { ...node, props: { ...node.props, [fieldId]: [to] } };
}

/** A test host over an empty graph, with `overrides` in place of its members. */
export function testBrowserHost(overrides: Partial<BrowserHost> = {}): TestBrowserHost {
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());
  let nodes: NodeMap = new Map();
  // A schema is one object per graph: the node map the host holds is the whole graph.
  let schema: SchemaIndex | null = null;
  const schemaNow = () => (schema ??= schemaOfGraph(nodes));
  let active: ActiveNode | null = null;
  let caret: CaretIntent | null = null;
  const held = new Map<string, HeldReport & { readonly owner: symbol }>();

  const host: TestBrowserHost = {
    rules: BUNDLED_RULES,
    setNodes: (next) => {
      nodes = new Map([...next].map((node) => [node.id, node]));
      schema = null;
      notify();
    },
    active: () => active,
    reports: () =>
      [...held.values()].map(({ pane, report, carryOut }) => ({ pane, report, carryOut })),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    nodes: () => nodes,
    schema: schemaNow,
    queries: () => null,
    isVirtual: () => false,
    ownerOf: () => null,
    referrersInto: () => new Map(),
    node: (id) => nodes.get(id),
    isActive: (nodeId, instanceKey) =>
      active?.nodeId === nodeId && active.instanceKey === instanceKey,
    editing: () => active !== null,
    // A stand-in page has had nothing happen on it.
    events: () => QUIET_ACTIVITY,
    // A stand-in selects nothing and has no rows to open or close.
    isSelected: () => false,
    isOpen: () => false,
    toggleCollapse: () => {},
    activateNode: (nodeId, cursorPos, instanceKey) => {
      active = { nodeId, instanceKey };
      caret = instanceKey === undefined ? null : { instanceKey, at: cursorPos ?? 0 };
      notify();
    },
    expandAncestors: () => {},
    pendingCaret: (instanceKey) => (caret?.instanceKey === instanceKey ? caret : null),
    placeCaret: () => {},
    consumeCaret: (instanceKey) => {
      if (caret?.instanceKey !== instanceKey) return null;
      const taken = caret;
      caret = null;
      return taken;
    },
    registerTextHost: () => {},
    unregisterTextHost: () => {},
    selectNode: () => {},
    setNodePaletteOpen: () => {},
    follow: () => {},
    wireNodes: () => NO_WIRE,
    appearance: () => LIGHT,
    prefs: () => PREFS,
    refLook: () => refLookOf(schemaNow()),
    zoomTo: () => {},
    zoomHome: () => {},
    graph: {
      state: () => AT_HOME,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      reach: () => true,
      reached: () => AT_HOME,
      drop: () => {},
    },
    debugFields: { ids: () => NO_IDS, toggle: () => {} },
    viewToolbars: { chosen: () => NO_TOOLBARS, show: () => {} },
    nodePaletteOpen: () => false,
    nodePaletteStep: () => null,
    nodeCommands: () => [],
    focusedPane: () => MAIN_PANE,
    navigatePane: () => {},
    viewCatalog: () => ({ keyOf: () => null }),
    writes: {
      ...INERT_WRITES,
      writeDocument: (write) => {
        const node = documentWritten(nodes.get(write.nodeId), write);
        if (node !== null) host.setNodes(new Map(nodes).set(node.id, node).values());
        return Promise.resolve(node !== null);
      },
    },
    invoke: (id) => noCall(id),
    askPurge: () => {},
    runCommand: () => Promise.resolve(),
    replacementApproved: () => true,
    subscribeManifest: () => () => {},
    serverReading: readingOf(() => host),
    // A stand-in has no server, so it knows of no action yet.
    actions: () => null,
    servedModules: () => Promise.resolve({}),
    screen: {
      report: (pane, owner, report, carryOut) => held.set(pane, { pane, owner, report, carryOut }),
      release: (pane, owner) => {
        if (held.get(pane)?.owner === owner) held.delete(pane);
      },
    },
    sandbox: {
      hostFrame: () => {
        throw new Error("this test host hosts no sandbox frame");
      },
      invokeAsScript: (invocation) => noCall(invocation.id),
      isTrusted: () => Promise.resolve(false),
      setTrusted: () => noCall("sandbox.trust"),
    },
    ...overrides,
  };
  return host;
}

/** A plugin that provides `host` as the page's `BrowserHost`, as the shell's host plugin does. */
export function testHostPlugin(host: BrowserHost): Plugin {
  return definePlugin({ name: "host", apply: (ctx) => ctx.provide(BrowserHostService, host) });
}
