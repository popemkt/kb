/**
 * What a surface that shows "nodes as a node opens" draws: the store's
 * default view type, for no node (`resolveDefaultViewType`), so the surface
 * names no view itself. The page's home (`HomeView`) and a scoped page
 * both show it. Where the store names a default this page holds no key for,
 * the resolver reads the nodes instead (`NodeReadView`, core's), so no
 * family is one the surface needs.
 */
import { useMemo } from "react";
import { Result } from "effect";
import { paramsFrom, resolveDefaultViewType } from "@kb/views";
import { logWarn } from "../lib/log";
import { ViewNotLoaded, ViewUnavailable } from "./view-unavailable";
import { ViewSlot } from "./view-slot";
import { usePageCatalog } from "../lib/page-catalog";
import { useSchema } from "../hooks";

export function DefaultViewSlot({
  subject,
  warnAs,
}: {
  /** What the slot is shown for: the scope root, or the node the page stands at. */
  readonly subject: string;
  /** Where a warning is logged from (`[kb/<warnAs>]`). */
  readonly warnAs: string;
}) {
  const catalog = usePageCatalog();
  const schema = useSchema();
  const shown = useMemo(() => {
    const resolved = resolveDefaultViewType(
      subject,
      catalog,
      (id) => schema.get(id),
      (warning) => logWarn(`[kb/${warnAs}] ${subject}: ${warning}`),
    );
    if (Result.isFailure(resolved)) return { kind: "broken", why: resolved.failure } as const;
    const target = resolved.success;
    // A view this host holds no key for is named by the view's own label.
    if (target.key === null) return { kind: "unloaded", label: target.listed.label } as const;
    const { key, input } = target;
    const params = paramsFrom(key, input);
    return Result.isSuccess(params)
      ? ({ kind: "shown", key, params: params.success } as const)
      : ({ kind: "unloaded", label: key.label } as const);
  }, [subject, catalog, schema, warnAs]);
  if (shown.kind === "broken") return <ViewUnavailable why={shown.why} placement="page" />;
  if (shown.kind === "unloaded") return <ViewNotLoaded label={shown.label} placement="page" />;
  const target = shown;
  return (
    <ViewSlot
      view={target.key}
      params={target.params}
      placement="page"
      subject={subject}
      fallback={<ViewNotLoaded label={target.key.label} placement="page" />}
    />
  );
}
