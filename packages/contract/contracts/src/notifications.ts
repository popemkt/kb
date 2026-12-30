import { z } from "zod";
import type { NodeLike } from "@kb/model";
import { Point } from "@kb/plugin";
import { CORE_POINT_DEFINITIONS } from "./point-definitions.ts";
export interface Notice {
  readonly key: string;
  readonly title: string;
  readonly at: number;
  readonly node: string;
}
export interface NoticeWindow {
  readonly from: number;
  readonly to: number;
}
export type NoticeReader = (
  nodes: ReadonlyMap<string, NodeLike>,
  window: NoticeWindow,
) => readonly Notice[];
export const NotificationPoint = Point<NoticeReader>()(
  CORE_POINT_DEFINITIONS.notifications.name,
  CORE_POINT_DEFINITIONS.notifications.spec,
);

export const Upcoming = /* @__PURE__ */ (() => {
  const instant = z.int().min(0).max(253402041600000);
  const fields = { title: z.string().trim().min(1), at: instant, node: z.string().min(1) };
  const candidate = z.object({ ...fields, key: z.string().min(1) });
  const receipt = z.object({ ...fields, id: z.string() });
  const limit = 128;
  const outputSchema = z.object({ items: z.array(receipt).max(limit) });

  return {
    id: "notifications.upcoming",
    inputSchema: z.object({ from: instant, to: instant }),
    outputSchema,
    candidate,
    receipt,
    limit,
  };
})();
