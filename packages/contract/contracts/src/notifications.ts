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
