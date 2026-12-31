/**
 * The outline family's frozen ids: the fields it seeds. Each is the editor's
 * own data, so it exists exactly while the family is composed.
 */
import type { DeclaredOptions, DisplayOption, NodeId, RefForm } from "@kb/model";
import { ROW_PLACES } from "@kb/views";
import type { ExportOptions } from "@kb/outline-paste";

export const OUTLINE_IDS = {
  /** The layout refers to the nodes that specify its parts and place limits. */
  layout: {
    rows: "sys.f.outline.layout",
    part: "sys.f.outline.part",
    rank: "sys.f.outline.rank",
    place: "sys.f.outline.place",
    when: "sys.f.outline.when",
    limit: "sys.f.outline.limit",
    places: ROW_PLACES,
    times: { always: "Always", point: "On pointing" },
  },
  /**
   * A node's own answer to each display option its tag opening offers
   * (checkbox, one, hidden): on or off for this node; absent, its view's
   * family's setting decides (`displayShownOf`, `@kb/outline-ui`).
   */
  displayFields: {
    preview: "sys.f.outline.preview",
    properties: "sys.f.outline.properties",
  } satisfies Readonly<Record<DisplayOption, NodeId>>,
  /**
   * Whether a collapsed parent's bullet shows how many children it has: a
   * setting of the family's node, off when it says nothing
   * (`showsChildCounts`).
   */
  childCountsField: "sys.f.outline.child-counts",
  /**
   * "Add description" / "Edit description": the node command, on ⌘K, the
   * node menu and Mod-Shift-E, that opens the node's description for editing
   * where it is drawn (DESIGN-UI.md → Outline editor, "A node's description").
   */
  describeCommand: "sys.cmd.outline.describe",
  arrangeCommand: "sys.cmd.outline.arrange-rows",
  /**
   * The keys over a phone's keyboard, in their order, a setting of the
   * family's node: ids with a space between them, `|` for a line. Unset,
   * the ones kb ships (`text-keys-order.ts`, `@kb/outline-ui`).
   */
  keysField: "sys.f.outline.keys",
  /** "Copy as…": the node command, on ⌘K, the node menu and Mod-Shift-C. */
  copyAsCommand: "sys.cmd.outline.copy-as",
  /**
   * The choice Copy as… opens on and writes, settings of the family's node:
   * the format, the references and the indent are fields whose options are
   * their children, and children and fields and tags are checkboxes. Unset,
   * each reads as the build's defaults (`copyChoiceOf`).
   */
  copy: {
    formatField: "sys.f.outline.copy.format",
    refsField: "sys.f.outline.copy.refs",
    indentField: "sys.f.outline.copy.indent",
    childrenField: "sys.f.outline.copy.children",
    fieldsAndTagsField: "sys.f.outline.copy.fields-and-tags",
  },
} as const;

/** Each provider owns its format options under the outline's Copy as… field. */
export const COPY_FORMAT_OPTIONS: DeclaredOptions = {
  field: OUTLINE_IDS.copy.formatField,
  prefix: "sys.outline.copy.format.",
};

/** The option of the copy references field that is form `form`. */
export const copyRefsOption = (form: RefForm): NodeId => `sys.outline.copy.refs.${form}`;

/** The option of the copy indent field that is `indent`. */
export const copyIndentOption = (indent: ExportOptions["indent"]): NodeId =>
  `sys.outline.copy.indent.${indent}`;
