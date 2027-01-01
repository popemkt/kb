/**
 * The outline's own node-palette steps, contributed through
 * `PaletteStepPoint` as any family's are: add or remove a tag, add or set a
 * field, turn a row into a reference, move rows to another node. A step a
 * command that acts on many opens writes its pick to every row it is about
 * (`targetNodeIds`) as one write (`asOneWrite`), what it mints made once. They are the same gesture over different node kinds, and
 * the same gesture as every other node picker (lib/picker): only the
 * candidate source, whether a new one may be minted, and the write vary. A
 * reference draws its candidates from `referenceCandidates`, as the text's
 * `[[` and `@` do.
 */
import {
  ArrowBendDownRightIcon,
  HashIcon,
  LinkSimpleIcon,
  PencilSimpleLineIcon,
  PlusIcon,
  SquaresFourIcon,
  TextTIcon,
} from "@phosphor-icons/react";
import type { ContributionEntry } from "@kb/plugin";
import type { ReactNode } from "react";
import {
  asOneWrite,
  browserHost,
  fieldUses,
  initialValueForType,
  nodeCandidates,
  orderCandidates,
  type NodeMap,
  type OutlineNode,
  type PaletteStep,
  type PickerCandidate,
  refUses,
  resolveFieldTypeById,
  resolveVisibleProps,
  rowsOfKind,
  schemaOf,
  shownNode,
  type SchemaIndex,
  notePick,
  recentPicks,
  REFERENCE_PICKS,
  referenceCandidates,
} from "@kb/ui-sdk";
import { ownerOfPage } from "./crumbs";
import { isSectionOf, outlineHostOfInstance } from "./outline-hosts";
import { outlineNodes, useOutlineStore } from "./outline.store";
import { canArrange, startLayout } from "./row-layout-session";
import { drawnFields } from "./row-plan";
import { moveRows } from "./row-moves";
import { expandReference, removeReference } from "./reference-steps";
import {
  declaresOptionSet,
  descriptionOf,
  fieldTypeOf,
  isSysPrefixed,
  nodeName,
  refName,
  selectionRoots,
  SYSTEM_IDS,
  typeRefsOf,
} from "@kb/model";
import { fieldGlyphOf } from "./value-views";
import { landInFieldsOf } from "./value-slot-nav";

/** `nodes` as candidates, by name. */
function byName(schema: SchemaIndex, nodes: readonly OutlineNode[]): PickerCandidate[] {
  return nodes
    .map((n) => ({
      id: n.id,
      label: nodeName(n.id, (id) => schema.get(id)),
      hint: descriptionOf(n),
    }))
    .toSorted((a, b) => a.label.localeCompare(b.label));
}

/**
 * The nodes of `kind` by name (`rowsOfKind`): the tags (`sys.tag`) the
 * add-tag step offers, the fields (`sys.field`) the add-field step offers,
 * and the same candidates wherever else a tag or a field is picked.
 */
export const kindCandidates = (schema: SchemaIndex, kind: string): PickerCandidate[] =>
  byName(schema, rowsOfKind(schema, kind));

/** The glyph a tag or a field is picked by: a tag's # in the tag's colour, a field's by its type. */
export function schemaMark(schema: SchemaIndex, id: string): ReactNode {
  const node = schema.get(id);
  const color = node?.tagColor;
  const type = () => fieldTypeOf(node?.props, (typed) => schema.get(typed));
  const Glyph = color === undefined ? fieldGlyphOf(type(), id) : HashIcon;
  return <Glyph size={12} className="text-mark-foreground" style={{ color }} aria-hidden />;
}

/** The tags or the fields by name, each with its glyph. */
export const markedCandidates = (schema: SchemaIndex, scope: "tag" | "field"): PickerCandidate[] =>
  kindCandidates(schema, SYSTEM_IDS[scope]).map((candidate) => ({
    ...candidate,
    glyph: schemaMark(schema, candidate.id),
  }));

function schemaCandidates(schema: SchemaIndex, scope: "tag" | "field"): PickerCandidate[] {
  const uses = scope === "tag" ? refUses(schema, SYSTEM_IDS.typeField) : fieldUses(schema);
  const candidates = markedCandidates(schema, scope).map((candidate) => {
    const count = uses.get(candidate.id) ?? 0;
    return { ...candidate, note: count === 1 ? "1 node" : `${count} nodes` };
  });
  return orderCandidates(candidates, {
    recent: recentPicks(scope),
    uses,
    emptyQuery: "recent-or-used",
  });
}

export const addTag: PaletteStep = {
  label: "Add tag",
  placeholder: "Search or name a tag...",
  icon: <HashIcon size={12} weight="bold" />,
  createLabel: (name) => `Create tag "${name}"`,
  candidates: (graph) => schemaCandidates(schemaOf(graph), "tag"),
  commit: async ({ targetNodeIds, pickedId, creating, name, writes: page }) => {
    // A tag made here and the rows it tags are one write, even over one row:
    // a refused tagging leaves no tag behind. Nothing here reads what it wrote.
    const id = await page.together(async (writes) => {
      const tagId = creating ? await writes.defineTag(name) : pickedId;
      if (tagId !== null) {
        await Promise.all(targetNodeIds.map((nodeId) => writes.addTag(nodeId, tagId)));
      }
      return tagId;
    });
    if (id !== null) notePick("tag", id);
  },
};

/** The tags the rows carry, by id: their kind slot, less the kinds themselves. */
const tagsCarried = (schema: SchemaIndex, rows: readonly string[]): Set<string> =>
  new Set(rows.flatMap((id) => typeRefsOf(schema.get(id)).filter((tag) => !isSysPrefixed(tag))));

const removeTag: PaletteStep = {
  label: "Remove tag",
  placeholder: "Search the tags these carry...",
  icon: <HashIcon size={12} weight="regular" />,
  // One in Trash is listed too: it is still on the row.
  candidates: (graph) => {
    const schema = schemaOf(graph);
    const carried = tagsCarried(schema, graph.targetNodeIds);
    return byName(
      schema,
      [...carried].flatMap((id) => schema.get(id) ?? []),
    );
  },
  commit: async ({ targetNodeIds, pickedId, writes: page }) => {
    const schema = browserHost().schema();
    const carrying = targetNodeIds.filter((id) => tagsCarried(schema, [id]).has(pickedId));
    await asOneWrite(page, carrying, (writes) =>
      Promise.all(carrying.map((id) => writes.removeTag(id, pickedId))),
    );
  },
};

export const addField: PaletteStep<string | null> = {
  label: "Add field",
  placeholder: "Search or name a field...",
  icon: <TextTIcon size={12} weight="bold" />,
  createLabel: (name) => `Create field "${name}"`,
  candidates: (graph) => schemaCandidates(schemaOf(graph), "field"),
  commit: async ({ targetNodeIds, schema, pickedId, creating, name, writes: page }) => {
    const { activeInstanceKey, selectedInstanceKey } = useOutlineStore.getState();
    const host = outlineHostOfInstance(activeInstanceKey ?? selectedInstanceKey);
    const id = await asOneWrite(page, targetNodeIds, async (writes) => {
      const fieldId = creating ? await writes.defineField(name) : pickedId;
      if (fieldId === null) return null;
      // An empty typed value is what makes the row appear and focusable; the
      // field's own declared type decides which editor that row gets.
      // A row that holds a value keeps it (`initializeProp`).
      const empty = initialValueForType(resolveFieldTypeById(fieldId, schema));
      await Promise.all(
        targetNodeIds.map(async (nodeId) => {
          // The fields of a tag's template are the tag's, and the tag's page shows them with no value.
          const owned = ownerOfPage(nodeId, outlineNodes().get(nodeId)?.parentId ?? null);
          if (owned !== null) await writes.addTagField(owned.owner, fieldId);
          if (!isSectionOf(host, nodeId)) await writes.initializeProp(nodeId, fieldId, empty);
        }),
      );
      return fieldId;
    });
    if (id !== null) notePick("field", id);
    return id;
  },
};

/** The fields the row of `rowId` draws as rows, as its fields section shows them: what Add value offers. */
function rowFields(nodes: NodeMap, schema: SchemaIndex, rowId: string | null): PickerCandidate[] {
  const row = rowId === null ? undefined : nodes.get(rowId);
  const shown = row === undefined ? undefined : shownNode(row, schema);
  if (shown === undefined) return [];
  return resolveVisibleProps(shown, schema)
    .filter((prop) => prop.placement === "row")
    .map((prop) => ({ id: prop.fieldId, label: prop.fieldName }));
}

/**
 * Add value… (the node menu): one row per field the row draws, and a pick
 * adds a value to that field where the row draws it, as the field's own "+"
 * does — its picker, or a new slot to type in, or the slot of a field that
 * holds none. A closed row is opened first, so the field is drawn.
 */
const addValue: PaletteStep = {
  label: "Add value",
  placeholder: "Search the fields this shows...",
  icon: <PlusIcon size={12} weight="bold" />,
  candidates: (graph) => rowFields(graph.nodes, browserHost().schema(), graph.anchorId),
  // No write: the value is added in the field, where it is drawn.
  commit: ({ targetNodeId, schema, pickedId }) => {
    const store = useOutlineStore.getState();
    const instanceKey = store.selectedInstanceKey ?? store.activeInstanceKey;
    const row = outlineNodes().get(targetNodeId);
    if (instanceKey !== null && row !== undefined) {
      const land = landInFieldsOf(instanceKey, shownNode(row, schema).id);
      if (!store.isOpen(instanceKey)) store.toggleCollapse(instanceKey);
      land(pickedId, "add");
    }
    return Promise.resolve();
  },
};

/**
 * Every option of every field that declares an option set, as "field:
 * option": what Set field offers. An option is its field's child, so the
 * option picked names its field.
 */
function fieldOptions(schema: SchemaIndex): PickerCandidate[] {
  const nameOf = (id: string) => refName(id, (other) => schema.get(other));
  return kindCandidates(schema, SYSTEM_IDS.field).flatMap((field) => {
    const node = schema.get(field.id);
    if (!declaresOptionSet(node)) return [];
    return (node?.children ?? []).flatMap((optionId) => {
      const option = schema.get(optionId);
      return option === undefined
        ? []
        : [
            {
              id: optionId,
              label: `${nameOf(field.id)}: ${nameOf(optionId)}`,
            },
          ];
    });
  });
}

// GAP [[01M7CY0205F8GSDTNMSSG35S97]]: only fields that declare an option set.
const setField: PaletteStep = {
  label: "Set field",
  placeholder: "Search a field's options...",
  icon: <PencilSimpleLineIcon size={12} weight="regular" />,
  candidates: (graph) => fieldOptions(schemaOf(graph)),
  commit: async ({ targetNodeIds, pickedId, writes: page }) => {
    const { graph } = browserHost();
    const field = graph.state().wireNodes.find((n) => n.children.includes(pickedId));
    if (field === undefined) return;
    // A field that holds one value has it replaced; one that holds many gains it.
    const value = { t: "ref", v: pickedId } as const;
    await asOneWrite(page, targetNodeIds, (writes) =>
      Promise.all(targetNodeIds.map((id) => writes.updateProp(id, field.id, value))),
    );
  },
};

const addRef: PaletteStep = {
  label: "Reference a node",
  placeholder: "Search for a node to reference...",
  icon: <LinkSimpleIcon size={12} weight="bold" />,
  // A reference to itself is not a reference.
  candidates: (graph) =>
    referenceCandidates(graph.nodes, graph.anchorId).filter(({ id }) => id !== graph.anchorId),
  limit: 12,
  commit: async ({ targetNodeId, pickedId, writes }) => {
    // The whole creation gesture, and nothing but existing primitives: point
    // the target field at the picked node, in place of any it points at (a
    // reference repointed). The field is the kind.
    const { graph } = browserHost();
    const held = graph.state().wireNodes.find((n) => n.id === targetNodeId)?.props[
      SYSTEM_IDS.refTargetField
    ]?.[0];
    await writes.updateProp(
      targetNodeId,
      SYSTEM_IDS.refTargetField,
      { t: "ref", v: pickedId },
      held,
    );
    notePick(REFERENCE_PICKS, pickedId);
  },
};

/** Whether `id` is one of `rows` or under one of them: where no row of them can move. */
function within(nodes: NodeMap, rows: ReadonlySet<string>, id: string): boolean {
  const seen = new Set<string>();
  for (
    let at: string | null = id;
    at !== null && !seen.has(at);
    at = nodes.get(at)?.parentId ?? null
  ) {
    if (rows.has(at)) return true;
    seen.add(at);
  }
  return false;
}

/** A move step's words: its title, and what its other pick (Alt) does. */
interface MoveWords {
  readonly label: string;
  readonly alternate: string;
}

/**
 * A move step (DESIGN-UI.md → Outline editor, "A row moves anywhere"): the
 * rows go to the end of the node picked, through the outline's one move, as
 * one write. `leavesReference` names the pick that leaves a reference where
 * each row was: Enter's, or Alt's (Alt+Enter, or an Alt-click).
 */
function moveStep(words: MoveWords, leavesReference: "enter" | "alt"): PaletteStep {
  return {
    ...words,
    placeholder: "Search for where to move it...",
    icon: <ArrowBendDownRightIcon size={12} weight="bold" />,
    candidates: (graph) => {
      const rows = new Set(graph.targetNodeIds);
      return nodeCandidates(graph.nodes, { exclude: (id) => within(graph.nodes, rows, id) });
    },
    limit: 12,
    commit: async ({ targetNodeIds, pickedId, alternate }) => {
      const store = useOutlineStore.getState();
      const drawn = store.selectedRows();
      const firstKey =
        drawn[0]?.instanceKey ?? store.activeInstanceKey ?? store.selectedInstanceKey ?? "";
      const lastKey = drawn.at(-1)?.instanceKey ?? firstKey;
      const nodes = outlineNodes();
      const ids = selectionRoots(targetNodeIds, (id) => nodes.get(id)?.parentId);
      await moveRows(
        ids,
        { firstKey, lastKey },
        { parent: pickedId },
        alternate === (leavesReference === "alt"),
      );
    },
  };
}

/** Move to…: Enter moves the rows; Alt+Enter leaves a reference where each was. */
const moveTo = moveStep({ label: "Move to", alternate: "leave a reference" }, "alt");

/** Move and leave reference…: the same move, the reference left on Enter; Alt+Enter moves only. */
const moveLeavingReference = moveStep(
  { label: "Move and leave reference", alternate: "move only" },
  "enter",
);

/** The fields `node`'s row draws, or offers as chips, that can be arranged. */
export const arrangeableFields = (node: OutlineNode, schema: SchemaIndex) =>
  drawnFields(node, schema).filter(({ fieldId }) => canArrange(fieldId, schema));

/** Which of the row's fields to arrange, where it draws more than one. */
const arrangeField: PaletteStep = {
  label: "Arrange a field",
  placeholder: "Search this row's fields...",
  icon: <SquaresFourIcon size={12} />,
  candidates: (graph) => {
    const schema = schemaOf(graph);
    const row = graph.anchorId === null ? undefined : graph.nodes.get(graph.anchorId);
    if (row === undefined) return [];
    const own = new Set(
      arrangeableFields(shownNode(row, schema), schema).map(({ fieldId }) => fieldId),
    );
    return markedCandidates(schema, "field").filter(({ id }) => own.has(id));
  },
  commit: ({ pickedId }) => Promise.resolve(startLayout(pickedId)),
};

/**
 * The outline's steps. Each is opened by its id in the outline's namespace,
 * `outline.add-tag` and so on, as any contribution is named.
 */
export const OUTLINE_STEPS: readonly ContributionEntry<PaletteStep>[] = [
  { id: "add-tag", value: addTag },
  { id: "remove-tag", value: removeTag },
  { id: "add-field", value: addField },
  { id: "set-field", value: setField },
  { id: "arrange-field", value: arrangeField },
  { id: "add-value", value: addValue },
  { id: "add-ref", value: addRef },
  { id: "move-to", value: moveTo },
  { id: "move-leaving-reference", value: moveLeavingReference },
  { id: "expand-reference", value: expandReference },
  { id: "remove-reference", value: removeReference },
];
