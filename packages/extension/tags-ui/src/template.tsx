import type { Preview } from "./preview";
import { create } from "zustand";
import { ArrowClockwiseIcon, PlusIcon } from "@phosphor-icons/react";
import { SYSTEM_IDS, isUnder, kindsOf } from "@kb/model";
import { TAG_IDS, templatePageId } from "@kb/tags";
import {
  nodeAction,
  nodeMenu,
  type CommandContext,
  type NodeCommand,
  type NodeMap,
  type PaletteStep,
  type PageWrites,
} from "@kb/ui-sdk";

export const usePreview = create<Preview | null>(() => null);

/** What a template is changed by, loaded with the first of it that is drawn or pressed. */
export const loaded = () => import("./loaded");
const add = async (writes: PageWrites, tag: string, from: string) =>
  (await loaded()).add(writes, tag, from);

function inside(nodes: NodeMap, id: string) {
  return isUnder({ parentOf: (key) => nodes.get(key)?.parentId }, id, TAG_IDS.templates);
}

function choices(nodes: NodeMap, id: string | null) {
  if (id === null || inside(nodes, id)) return [];
  const parent = nodes.get(id)?.parentId;
  if (parent === null || parent === undefined) return [];
  return (nodes.get(parent)?.tags ?? []).filter(
    (tag) => tag.state === "live" && tag.id !== SYSTEM_IDS.tag,
  );
}

function targets({ outline, target }: CommandContext) {
  return choices(outline.nodes, target.nodeId);
}

export const chooseTemplate: PaletteStep = {
  label: "Add to template",
  placeholder: "Choose a tag…",
  icon: <PlusIcon size={14} weight="bold" />,
  candidates: ({ nodes, anchorId }) =>
    choices(nodes, anchorId).map(({ id, name }) => ({ id, label: "#" + name })),
  commit: ({ targetNodeId, pickedId, writes }) => add(writes, pickedId, targetNodeId),
};

export const commands: readonly NodeCommand[] = [
  {
    id: "add-to-template",
    menu: nodeMenu("make", 65),
    when: (ctx) => targets(ctx).length > 0,
    chrome: (ctx) => {
      const tags = targets(ctx);
      return {
        label:
          tags.length === 1 ? "Add to the #" + tags[0]?.name + " template" : "Add to a template…",
        icon: <PlusIcon size={14} weight="bold" />,
      };
    },
    run: (ctx) => {
      const tags = targets(ctx);
      const [tag] = tags;
      if (!tag) return;
      if (tags.length > 1) return ctx.palette.openStep("tags.choose-template");
      return nodeAction(ctx, (id) => add(ctx.writes, tag.id, id));
    },
  },
  {
    id: "update-from-template",
    menu: nodeMenu("make", 66),
    when: ({ outline: { nodes }, target: { nodeId } }) => {
      if (nodeId === null || inside(nodes, nodeId)) return false;
      const row = nodes.get(nodeId);
      return kindsOf(row, (id) => nodes.get(id)).some((tag) => nodes.has(templatePageId(tag)));
    },
    chrome: () => ({
      label: "Update from template",
      icon: <ArrowClockwiseIcon size={14} weight="bold" />,
    }),
    run: (ctx) => nodeAction(ctx, async (node) => (await loaded()).update(ctx.writes, { node })),
  },
];
