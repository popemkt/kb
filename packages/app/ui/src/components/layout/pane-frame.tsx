import { useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import {
  cn,
  focusPageIn,
  matchRoute,
  NotFound,
  PanePageContext,
  RoutePoint,
  useContributions,
  ViewSlot,
  WorkspaceState,
  type ResolvedRoute,
  contributionMark,
  pointMark,
  ViewPoint,
} from "@kb/ui-sdk";
import { PageBackdropHost, ThemeArt } from "@kb/appearance-kit";
import { paneSubjectAt, subjectOf } from "@/lib/pane-subject";
import { pageEditor } from "@/stores/page-editor";
import { scrollRegions } from "@/stores/pane-scroll";
import { PaneTrash } from "./pane-trash";

const NOT_FOUND = <NotFound what="Page" back={{ label: "Home", path: "/" }} />;

/**
 * A pane's scroll region.
 *
 * Its scrollbar takes no room, as every scroller's here (`lib/scrollbars.ts`),
 * so its content box is the pane's whole width whether or not this view
 * overflows: a long view and a short one resolve to the same width, and a
 * breakout (a region-spanning backdrop, a table) runs to the pane's edge.
 *
 * A scrolling region leaves room after the page's end, so whatever the page
 * ends with (an outline's References, a section below them) can be
 * scrolled up off the pane's bottom edge. The room is the region's, never a
 * part's: a view drawn inside another page adds none, so it opens no gap
 * before what follows it.
 *
 * It is the page's paint root (`isolate`): what a page paints behind its
 * content, a page head's backdrop (`PageBackdrop`), stands in the region's
 * negative layer, under every box of the page and over the shell's ground,
 * and is never carried under a background an ancestor paints.
 */
function ScrollRegion({
  scroll,
  children,
}: {
  /** Canvas owns its own viewport and deliberately does not scroll. */
  readonly scroll: boolean;
  readonly children: ReactNode;
}) {
  return (
    <main
      className={cn(
        "isolate min-h-0 flex-1",
        scroll ? "overflow-x-auto overflow-y-auto" : "overflow-hidden",
        // The room after the page's end is the region's (above), and what the keys over a phone's keyboard cover.
        scroll && "pb-[calc(10rem+var(--kb-under-keys,0px))]",
      )}
      data-main-region={scroll ? "scroll" : "fixed"}
      onClick={(e) => {
        // The region's own space, beside the page and after its end, is the
        // page's to a person: a click there lets go of the row they were in.
        // A drag that selected text and ended there is no click on it.
        if (e.target !== e.currentTarget) return;
        if (document.getSelection()?.isCollapsed === false) return;
        pageEditor().getState().selectNode(null);
        focusPageIn(e.currentTarget);
      }}
    >
      {children}
    </main>
  );
}

/**
 * A page framed as its route says (its `frame`): in a scroll region that
 * scrolls, in one that does not (a page with its own viewport), or not at
 * all (a page that frames itself). The one place a page is framed, so a page
 * reached through a route and one a route resolves to another view
 * (`/node/<id>`, `NodeViewSurface`) are framed alike, and a pane holds
 * exactly one scroll region, never one nested in another.
 */
export function PageFrame({
  frame,
  children,
}: {
  readonly frame: ResolvedRoute["frame"];
  readonly children: ReactNode;
}) {
  return frame === "full" ? (
    children
  ) : (
    <ScrollRegion scroll={frame === "scroll"}>{children}</ScrollRegion>
  );
}

/**
 * The matched route's view, in the page slot. A plugin's page owns its own
 * boundary; the slot's only keeps a page that lacks one from taking the pane
 * down with it. A route whose view is not loaded is not found.
 */
function RouteBody({ route, subject }: { route: ResolvedRoute; subject: string | undefined }) {
  const nodeId = subjectOf(route.params);
  const panePage = useMemo(
    () => (nodeId === undefined ? null : { view: route.view.id, nodeId }),
    [route.view.id, nodeId],
  );
  return (
    <PanePageContext.Provider value={panePage}>
      <ViewSlot
        view={route.view}
        params={route.params}
        placement="page"
        fallback={NOT_FOUND}
        pending={<WorkspaceState title={route.pendingTitle} loading />}
        {...(subject === undefined ? {} : { subject })}
      />
    </PanePageContext.Provider>
  );
}

/**
 * What a pane shows at `path`: the page the route table resolves it to, with
 * the route's chrome above it, the bar that says its node is in Trash, and, unless the page owns its own viewport, a
 * scroll region around it, and the theme's pane plane over it. A path no
 * route owns is not found.
 *
 * `subject` is what the pane's slot shows its page for where panes nest (a
 * dashboard's panes give their locations), so a layout open inside itself is
 * a repeat the slot refuses rather than a page drawn forever.
 */
export function PaneFrame({ path, subject }: { readonly path: string; readonly subject?: string }) {
  const pane = useRef<HTMLDivElement>(null);
  // The region outlives the page it scrolled, so a page that follows another
  // starts at its top; Back and Forward go on from there to where it was left
  // (`pane-scroll`).
  const shown = useRef(path);
  useLayoutEffect(() => {
    if (pane.current === null || shown.current === path) return;
    shown.current = path;
    scrollRegions(pane.current)[0]?.scrollTo({ top: 0, left: 0 });
  }, [path]);
  const routes = useContributions(RoutePoint);
  const route = matchRoute(routes, path);
  const node = paneSubjectAt(route, "") ?? "";
  const body = route === null ? NOT_FOUND : <RouteBody route={route} subject={subject} />;
  return (
    <div
      ref={pane}
      className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col"
      data-pane-path={path}
      {...pointMark(RoutePoint, ViewPoint)}
      {...(route === null
        ? {}
        : contributionMark([RoutePoint, route.view.id], [ViewPoint, route.view.id]))}
    >
      {route?.chrome}
      {node !== "" && <PaneTrash id={node} />}
      {/* Above the router: the backdrop outlives the page under it, drawn in whichever head declares it. */}
      <PageBackdropHost>
        <PageFrame frame={route?.frame ?? "scroll"}>{body}</PageFrame>
      </PageBackdropHost>
      {/* Over this pane: the theme's gesture for this pane's own page change,
       * keyed on its path, so moving the focus between panes plays nothing
       * (`.kb-veil`: hidden under reduced motion and with `pageWipe` off). */}
      <div className="kb-veil pointer-events-none absolute inset-0 z-40">
        <ThemeArt plane="pane" path={path} />
      </div>
    </div>
  );
}
