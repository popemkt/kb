import { useEffect, useState } from "react";
import { availableIn, decidedActions, ExtensionRowSchema, PAGE_WIRE } from "@kb/contracts";
import { type LockRefusal, extensionNameOf } from "@kb/model";
import { LOCK_PEOPLE, lockRefusalFor, pageLocks, type LockRule } from "@kb/locks";
import {
  browserHost,
  Button,
  Dialog,
  runKeyCall,
  schemaOf,
  usePageGraph,
  type SchemaIndex,
} from "@kb/ui-sdk";
import { z } from "zod";
import { heading, type Target } from "./read";

const idOnly = z.object({
  properties: z.object({ id: z.object({ type: z.literal("string") }) }),
  required: z.array(z.literal("id")).optional(),
});

async function offered(rule: LockRule) {
  const result = await browserHost().invoke("kb.manifest", { schemas: rule.edit !== null });
  if (result.status === "failed") return undefined;
  const catalog = z.object({ extensions: z.array(ExtensionRowSchema) }).safeParse(result.output);
  const owner = extensionNameOf(rule.holder);
  const row = catalog.data?.extensions.find(
    (entry) => entry.name === owner && entry.shadowed === undefined,
  );
  if (!catalog.success) return undefined;
  if (row?.enabled !== true) return "settings";
  if (rule.edit === null) return undefined;
  const actions = decidedActions(result);
  const action = actions.find((entry) => entry.id === rule.edit);
  if (
    action &&
    availableIn(actions, action.id, PAGE_WIRE, "write") &&
    idOnly.safeParse(action.inputSchema).success
  )
    return "edit";
  return undefined;
}

function coverage(rule: LockRule, label: (id: string) => string, reference: boolean) {
  const list = new Intl.ListFormat("en-GB");
  const protects = rule.parts;
  const parts = [];
  if (protects.includes("node"))
    parts.push(reference ? "its text and tags" : "its text, tags and place");
  const fields = protects.includes("fields");
  if (fields) parts.push("its fields");
  if (protects.includes("values")) {
    const names = rule.fields.map(label);
    parts.push(
      names.length
        ? (names.length === 1 ? "the value of " : "the values of ") + list.format(names)
        : fields
          ? "their values"
          : "its field values",
    );
  }
  if (protects.includes("children")) parts.push("the list directly under it");
  return "Protected: " + list.format(parts) + ".";
}

function explanation({ id, field }: Target, rule: LockRule, get: SchemaIndex["get"]) {
  return field === undefined
    ? lockRefusalFor(id, rule, "text", get)
    : lockRefusalFor(id, rule, "value", get, { field });
}

function useOffer(
  rule: LockRule | undefined,
  target: Target,
  unavailable: string | undefined,
  close: () => void,
) {
  const [answer, setAnswer] = useState<{
    rule: LockRule;
    action: "settings" | "edit" | undefined;
  }>();
  const offer = answer?.rule === rule ? answer?.action : undefined;
  useEffect(() => {
    if (target.reason !== undefined) return undefined;
    if (!rule) return close();
    if (rule.holder === LOCK_PEOPLE || unavailable !== undefined) return undefined;
    let active = true;
    void offered(rule)
      .catch(() => undefined)
      .then((action) => {
        if (active) setAnswer({ rule, action });
      });
    return () => {
      active = false;
    };
  }, [rule, unavailable, close, target.reason]);
  return offer;
}

function protection(
  target: Target,
  rules: readonly LockRule[],
  { by, holder }: LockRefusal,
  offline: boolean,
  schema: SchemaIndex,
) {
  const reference = target.row !== target.id && schema.shownIdOf(target.row) === target.id;
  const placementOnly = target.place !== undefined && !reference;
  const label = (key: string) => schema.get(key)?.text.trim() ?? key;
  const hand = holder === LOCK_PEOPLE;
  return (
    <>
      {reference && <p>Locks the note itself, everywhere it shows.</p>}
      {target.place !== undefined && (
        <p>
          {target.place === LOCK_PEOPLE
            ? "This reference is locked in place."
            : target.place + " keeps this reference in place."}
        </p>
      )}
      {!placementOnly && (
        <p>
          {hand
            ? "Nobody can change or delete it by accident, you included."
            : offline
              ? `${by} is not running. Its data stays protected.`
              : `Only ${by} can change what it keeps.`}
        </p>
      )}
      {!placementOnly &&
        rules.map((part) => (
          <p className="text-muted-foreground" key={part.holder + part.target}>
            {part.source === "tag" && `#${label(part.target)} · `}
            {part.holder !== holder && `${label(part.holder)} · `}
            {coverage(part, label, reference)}
          </p>
        ))}
    </>
  );
}

export default function Details({ target, close }: { target: Target; close: () => void }) {
  const schema = usePageGraph(schemaOf);
  const { id, field } = target;
  const rules = pageLocks(schema.get, id, field);
  const rule = rules[0];
  const reason = rule && explanation(target, rule, schema.get);
  const hand = rule?.holder === LOCK_PEOPLE;
  const unavailable = reason?.holderState;
  const offer = useOffer(rule, target, unavailable, close);
  if (target.reason !== undefined)
    return (
      <Dialog anchor={target.button} title="Read only" onClose={close}>
        {target.reason}
      </Dialog>
    );
  if (!reason) return null;
  const host = browserHost();
  const anchor = target.button;
  const action = (run: () => void) => () => {
    close();
    run();
  };
  const offline = unavailable !== undefined || offer === "settings";
  const { edit } = rule;
  const more =
    hand &&
    schema.shownIdOf(target.row) === id &&
    rule.parts.includes("node") &&
    !rule.parts.includes("children");
  if (unavailable === "unreadable")
    return (
      <Dialog anchor={anchor} title="Update kb" onClose={close}>
        {heading(reason)}
      </Dialog>
    );
  return (
    <Dialog
      anchor={anchor}
      title={heading(reason)}
      onClose={close}
      className="sm:max-w-sm"
      actions={
        hand ? (
          <Button onClick={action(() => void host.writes.writeAction("node.unlock", { id }))}>
            Unlock
          </Button>
        ) : offline ? (
          <Button
            onClick={action(() => host.navigatePane(host.focusedPane(), "/settings/extensions"))}
          >
            See {reason.by} in Settings
          </Button>
        ) : offer === "edit" && edit !== null ? (
          <Button
            variant="primary"
            onClick={action(
              () => void runKeyCall({ type: "runAction", action: edit, input: { id } }),
            )}
          >
            Edit in {reason.by}
          </Button>
        ) : null
      }
    >
      <div className="grid gap-2 text-label">
        {protection(target, rules, reason, offline, schema)}
        {more && (
          <>
            <Button
              className="justify-self-start"
              onClick={action(
                () => void host.writes.writeAction("node.lock", { id, parts: ["children"] }),
              )}
            >
              Also lock the list under it
            </Button>
            <p className="text-caption text-muted-foreground">
              Rows can not be added, removed or moved. Each row can still be edited.
            </p>
          </>
        )}
      </div>
    </Dialog>
  );
}
