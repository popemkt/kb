import { listOntologyItems, ontologyPath, ontologyScope } from "@/lib/ontology-scope";
import { useCallback, useEffect, useMemo, useState } from "react";
import { HexagonIcon, PlusIcon } from "@phosphor-icons/react";
import { OntologyScopeBar } from "@/components/ontology/ontology-scope-bar";
import {
  ONTOLOGY_GRAPH_VIEW,
  OntologyListView,
  OntologyScopeView,
  type OntologyScopeParams,
  viewNamed,
} from "@kb/views";
import { isOntologyNode, plainWords } from "@kb/model";
import {
  lazy,
  useGraphRead,
  useSchema,
  nameIn,
  browserHost,
  type MatchedRoute,
  navigate,
  NotFound,
  OntologyPicker,
  paramsOf,
  schemaOf,
  SidebarRow,
  SidebarSection,
  textOr,
  ViewErrorBoundary,
  type ViewProps,
  ViewSlot,
  ViewNotLoaded,
} from "@kb/ui-sdk";
import { DefaultViewSlot } from "@/lib/default-view";
import { usePageCatalog } from "@/lib/view-catalog";
import { useGraphStore } from "@/stores/graph.store";

const OntologyPage = lazy(() =>
  import("@/components/ontology/ontology-page").then((m) => ({ default: m.OntologyPage })),
);
const OntologyListPage = lazy(() =>
  import("@/components/ontology/ontology-list-page").then((m) => ({
    default: m.OntologyListPage,
  })),
);

/** The `#ontology` node the URL names, or undefined when the workspace holds none by that id. */
function useOntologyNode(id: string) {
  const wireNodes = useGraphStore((s) => s.wireNodes);
  return useMemo(() => wireNodes.find((n) => n.id === id && isOntologyNode(n)), [wireNodes, id]);
}

/** Scope chip fed from the store's resolved membership; none for an ontology that is not there. */
export function OntologyChrome({ params }: { readonly params: OntologyScopeParams }) {
  const { id } = params;
  const members = useGraphStore((s) => s.scopeMembers);
  const warnings = useGraphStore((s) => s.scopeWarnings);
  const { leaveScope } = browserHost().graph;
  const onto = useOntologyNode(id);
  const schema = useSchema();
  if (onto === undefined) return null;
  const label = textOr(nameIn(schema, onto.id), "Untitled ontology");
  return (
    <OntologyScopeBar
      ontologyId={id}
      label={label}
      memberCount={members?.size ?? 0}
      warnings={warnings.map((warning) => plainWords(warning, (ref) => schema.get(ref)))}
      view={params.view}
      onExit={leaveScope}
    />
  );
}

/**
 * An ontology's scope, projected onto the view the URL names. The scope lives
 * in the URL; the store follows it while this view is mounted. The outline
 * and the graph are other plugins' views, embedded by key.
 */
export function OntologySurface({ params }: ViewProps<OntologyScopeParams>) {
  const { id, view } = params;
  const { setScope } = browserHost().graph;
  const exists = useOntologyNode(id) !== undefined;
  useEffect(() => {
    if (!exists) return undefined;
    setScope(ontologyScope(id));
    return () => setScope(null);
  }, [id, exists, setScope]);

  if (!exists)
    return <NotFound what="Ontology" id={id} back={{ label: "All ontologies", path: "/o" }} />;
  if (view === "graph") return <OntologyGraph ontologyId={id} />;
  return (
    <ViewErrorBoundary title="Ontology crashed" resetKey={`${id}:${view}`}>
      {view === "page" ? <OntologyPage ontologyId={id} /> : <ScopeDefaultView ontologyId={id} />}
    </ViewErrorBoundary>
  );
}

/**
 * The graph's page, by its id (`ONTOLOGY_GRAPH_VIEW`), through the page's
 * catalog. While the graph is off its view is listed by no key, and the tab
 * says it cannot be shown here, by the label the catalog names it by (its
 * option node's), else by its id.
 */
function OntologyGraph({ ontologyId }: { readonly ontologyId: string }) {
  const catalog = usePageCatalog();
  const wireNodes = useGraphStore((s) => s.wireNodes);
  const key = catalog.keyOf(ONTOLOGY_GRAPH_VIEW);
  const label = useMemo(
    () =>
      viewNamed(ONTOLOGY_GRAPH_VIEW, catalog, (id) => wireNodes.find((n) => n.id === id))?.label,
    [catalog, wireNodes],
  );
  const unavailable = <ViewNotLoaded label={label ?? ONTOLOGY_GRAPH_VIEW} placement="page" />;
  if (key === null) return unavailable;
  return (
    <ViewSlot view={key} params={{ scope: ontologyId }} placement="page" fallback={unavailable} />
  );
}

/**
 * The scope's nodes as a node that names no view opens: the store's default
 * view type, shown for no node (`DefaultViewSlot`), so the ontology names no
 * other plugin's view.
 */
function ScopeDefaultView({ ontologyId }: { readonly ontologyId: string }) {
  const schema = useGraphStore(schemaOf);
  const lookup = useCallback((node: string) => schema.get(node), [schema]);
  return <DefaultViewSlot subject={ontologyId} lookup={lookup} warnAs="ontology" />;
}

export function OntologyListSurface() {
  return (
    <ViewErrorBoundary title="Ontologies crashed" resetKey="ontology-list">
      <OntologyListPage />
    </ViewErrorBoundary>
  );
}

export function OntologyScopePicker({ view }: { readonly view: string }) {
  const schema = useSchema();
  const items = useMemo(() => listOntologyItems(schema), [schema]);
  if (view !== ONTOLOGY_GRAPH_VIEW || items.length === 0) return null;
  return (
    <OntologyPicker
      ontologies={items}
      activeId={null}
      placeholder="all nodes"
      onSelect={(id) => navigate(ontologyPath(id, "graph"))}
    />
  );
}

export function OntologySection({ route }: { readonly route: MatchedRoute | null }) {
  const scope = paramsOf(route, OntologyScopeView);
  const { schema } = useGraphRead();
  const ontologies = useMemo(() => listOntologyItems(schema), [schema]);
  const [creating, setCreating] = useState(false);
  const onNew = async () => {
    if (creating) return;
    setCreating(true);
    try {
      const id = await browserHost().writes.defineOntology();
      if (id !== null) navigate(ontologyPath(id));
    } finally {
      setCreating(false);
    }
  };
  return (
    <SidebarSection>
      <SidebarRow
        label="Ontologies"
        icon={<HexagonIcon size={14} />}
        active={paramsOf(route, OntologyListView) !== null}
        onClick={() => navigate("/o")}
      />
      {ontologies.map((o) => (
        <SidebarRow
          key={o.id}
          label={o.label}
          indented
          active={scope?.id === o.id}
          onClick={() => navigate(ontologyPath(o.id))}
        />
      ))}
      <SidebarRow
        label={creating ? "Creating…" : "New ontology"}
        icon={<PlusIcon size={14} />}
        indented
        muted
        onClick={() => void onNew()}
      />
    </SidebarSection>
  );
}
