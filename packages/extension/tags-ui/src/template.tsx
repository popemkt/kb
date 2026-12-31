import type { Preview } from "./preview";
import { create } from "zustand";
import { ArrowClockwiseIcon, PlusIcon } from "@phosphor-icons/react";
import { SYSTEM_IDS, isUnder, kindsOf } from "@kb/model";
import { TAG_IDS, templatePageId, TemplateChanges } from "@kb/tags";
import {
  browserHost,
  nodeArrived,
  failureText,
  followToPage,
  navigate,
  nodeAction,
  nodeMenu,
  toast,
  wordsOf,
  type CommandContext,
  type NodeCommand,
  type NodeMap,
  type PaletteStep,
  type PageWrites,
} from "@kb/ui-sdk";
import { nodePath } from "@kb/views";

async function act(body: () => Promise<void>) {
  try {
    await body();
  } catch (cause) {
    toast(wordsOf(cause));
  }
}

async function call(verb: string, input: unknown) {
  const answer = await browserHost().invoke("ext.tags." + verb, input);
  if (answer.status === "failed") throw new Error(failureText(answer));
  return answer.output;
}

export function openTemplate(tag: string) {
  return act(async () => {
    const id = templatePageId(tag);
    const host = browserHost();
    if (host.node(id)?.parentId !== TAG_IDS.templates) {
      await call("template", { tag });
      await nodeArrived(id);
    }
    navigate(nodePath(id));
    followToPage();
  });
}

export const usePreview = create<Preview | null>(() => null);

export function update(writes: PageWrites, scope: { tag: string } | { node: string }) {
  return act(async () => {
    const expected = TemplateChanges.parse(await call("preview", scope));
    if (!expected.affected && !expected.blocked) {
      toast("Already up to date.", "info");
      return;
    }
    usePreview.setState({
      expected,
      apply: !expected.affected
        ? null
        : () =>
            act(async () => {
              await writes.writeAction("ext.tags.update", { ...scope, expected });
            }),
    });
  });
}

function add(writes: PageWrites, tag: string, from: string) {
  return act(async () => {
    if (!(await writes.writeAction("ext.tags.template", { tag, from }))) return;
    toast("Added to the template.", "info");
  });
}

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
    run: (ctx) => nodeAction(ctx, (node) => update(ctx.writes, { node })),
  },
];
