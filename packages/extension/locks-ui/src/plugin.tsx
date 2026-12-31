import { rowPart } from "@kb/views";
import { Effect } from "effect";
import type { ReactNode } from "react";
import { InfoIcon, LockSimpleIcon } from "@phosphor-icons/react";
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

import { close, heading, show, targetOf } from "./read";
import { Surface } from "./surface";

function mark(row: string, field?: string, reason?: string | null) {
  const target = targetOf(row, field, reason);
  if (!target) return null;
  const Icon = target.reason !== undefined ? InfoIcon : LockSimpleIcon;
  const button = (
    <button
      type="button"
      data-read-only="true"
      data-lock-for={target.id}
      data-lock-row={row}
      data-lock-field={field}
      aria-label={
        target.reason ??
        (field !== undefined ? "Why this value is locked" : "Why this row is locked")
      }
      aria-haspopup="dialog"
      className="inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-mark-foreground hover:bg-foreground/[0.06]"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        show(target, event.currentTarget);
      }}
    >
      <Icon size={12} weight="bold" />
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
  when: ({ target: { nodeId } }) => {
    const host = browserHost();
    const id = nodeId === null ? undefined : host.schema().shownIdOf(nodeId);
    if (id === undefined || isSysPrefixed(id) || host.graph.state().index?.isVirtual(id) === true)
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
    nodeAction(ctx, async (row, writes) => {
      const id = browserHost().schema().shownIdOf(row);
      if (id !== undefined && (await writes.writeAction("node.lock", { id, parts: byHand })))
        show(targetOf(row));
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
          icon: LockSimpleIcon,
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
        open: (id, field) => show(targetOf(id, field)),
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
