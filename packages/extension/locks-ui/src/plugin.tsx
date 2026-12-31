import { rowPart } from "@kb/views";
import { Effect } from "effect";
import type { ReactNode } from "react";
import { LockSimpleIcon } from "@phosphor-icons/react";
import { familyTags } from "@kb/contracts";
import { isSysPrefixed } from "@kb/model";
import { definePlugin } from "@kb/plugin";
import { LOCK_PEOPLE, locksExtension, locksPlugin, pageLocks } from "@kb/locks";
import {
  browserHost,
  BrowserHostService,
  CommandPoint,
  nodeAction,
  nodeMenu,
  OverlayPoint,
  Reveal,
  WriteHelp,
  type NodeCommand,
} from "@kb/ui-sdk";

import { close, heading, kept, open } from "./read";
import { Surface } from "./surface";

function mark(id: string, field?: string) {
  if (!kept(id, field)) return null;
  const button = (
    <button
      type="button"
      data-read-only="true"
      data-lock-for={id}
      data-lock-field={field}
      aria-label={field !== undefined ? "Why this value is locked" : "Why this row is locked"}
      aria-haspopup="dialog"
      className="inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-mark-foreground hover:bg-foreground/[0.06]"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        open(id, field, event.currentTarget);
      }}
    >
      <LockSimpleIcon size={12} weight="bold" />
    </button>
  );
  return field !== undefined ? (
    <Reveal by="field" touch="focus" className="absolute right-0 top-0">
      {button}
    </Reveal>
  ) : (
    button
  );
}

const byHand = ["node", "fields", "values"] as const;
const lock: NodeCommand = {
  id: "lock",
  menu: nodeMenu("make", 60),
  chrome: () => ({ label: "Lock", icon: <LockSimpleIcon size={14} /> }),
  when: ({ target: { nodeId: id } }) => {
    const host = browserHost();
    if (id === null || isSysPrefixed(id) || host.graph.state().index?.isVirtual(id) === true)
      return false;
    const schema = host.schema();
    if (!schema.has(id) || schema.trashRootOf(id) !== undefined) return false;
    return pageLocks(schema.get, id).every(
      (rule) =>
        rule.holder === LOCK_PEOPLE &&
        (rule.fields.length > 0 || byHand.some((part) => !rule.parts.includes(part))),
    );
  },
  run: (ctx) =>
    nodeAction(ctx, async (id, writes) => {
      if (await writes.writeAction("node.lock", { id, parts: byHand })) open(id);
    }),
};

const point = "outline.row-part";
const row = definePlugin({
  name: "padlock",
  // Only this optional contribution needs the outline. The parent also runs without it.
  tags: ["ui"],
  uses: [point],
  apply: (ctx) =>
    Effect.gen(function* () {
      yield* ctx.contribute(yield* ctx.point(point), {
        id: "lock",
        value: rowPart({
          savedId: "outline.lock",
          label: "Padlock",
          required: true,
          when: "point",
          places: ["end", "gutter", "before", "after", "rightGutter"],
          draw: (_: unknown, pieces: { notice?: ReactNode }) => pieces.notice,
        }),
      });
    }),
});

export const locksUiPlugin = definePlugin({
  name: locksExtension.name,
  tags: familyTags(locksExtension, "ui"),
  inject: [BrowserHostService],
  apply: (ctx) =>
    Effect.gen(function* () {
      yield* ctx.plugin(locksPlugin);
      yield* ctx.provide(WriteHelp, {
        mark,
        open,
        words: (reason) => (reason.rule === "kept" ? heading(reason) : undefined),
      });
      yield* ctx.contribute(CommandPoint, { id: lock.id, value: lock });
      yield* ctx.contribute(OverlayPoint, {
        id: "details",
        value: { order: 32, Component: Surface },
      });
      yield* ctx.plugin(row);
      yield* Effect.addFinalizer(() => Effect.sync(close));
    }),
});
