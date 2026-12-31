import { Predicate } from "effect";
import type { NoticeReader } from "./notifications.ts";
import { z } from "zod";
import { TxReactionSchema } from "./tx-match.ts";
/** Shared host point metadata, consumed by the keys in every host. */
import type { PointSpec } from "@kb/plugin";

export interface PointDefinition {
  readonly name: string;
  readonly spec: PointSpec;
  /** Resolved through ctx.point rather than an imported host key. */
  readonly declared?: true;
}

/**
 * The steps of a call, in the order the invoke core takes them, by which a
 * point says when it is asked (`PointAbout.at`).
 */
export const CALL_STAGES = [
  { id: "arrive", title: "A call arrives", line: "Who is asking, and what they mean by “this”." },
  { id: "shape", title: "Its input is shaped", line: "In order going in; in reverse coming out." },
  {
    id: "decide",
    title: "It is allowed, or not",
    line: "Asked before it runs, and again at the commit.",
  },
  { id: "run", title: "The action runs", line: "One transaction, whoever called it." },
  { id: "react", title: "Others react", line: "After the commit, each on its own." },
] as const satisfies readonly {
  readonly id: string;
  readonly title: string;
  readonly line: string;
}[];

/** Native ownership is build policy, independent of point availability or switches. */
export const CORE_POINT_NAMESPACES = ["kb", "ui", "action", "tx", "identity"] as const;

export const CORE_POINT_DEFINITIONS = {
  colorTokens: {
    name: "ui.color-tokens",
    spec: {
      about: {
        title: "Colour tokens",
        noun: "colour tokens",
        summary:
          "Declare a colour your page half draws with, and its fallback where no stylesheet runs.",
      },
      contract: z.record(z.string().startsWith("--"), z.string()),
      cardinality: "keyed",
      combine: "compose declared fallback maps; conflicting values are refused",
      kernel: ["registry", "server", "page"],
      tier: "T3",
    },
  },
  paletteStep: {
    declared: true,
    name: "ui.palette-steps",
    spec: {
      about: {
        title: "Picker steps",
        noun: "picker steps",
        summary: "Add a step to the node palette: a list to pick from, and the write a pick makes.",
        seen: {
          on: "/",
          how: "Open a row's menu (⌘K on the row) and pick “Add tag”: the list it asks from is one.",
        },
      },
      cardinality: "keyed",
      combine: "lookup by contribution id",
      kernel: "page",
      tier: "T3",
      nameBy: "label",
    },
  },
  notifications: {
    name: "kb.notifications",
    spec: {
      about: {
        title: "Notifications",
        noun: "notification readers",
        summary: "Tell people about a node at a particular time.",
        at: "run",
      },
      contract: z.custom<NoticeReader>(Predicate.isFunction),
      cardinality: "list",
      combine: "earliest in the requested window across independent readers",
      kernel: "registry",
      tier: "T3",
    },
  },
  txAfter: {
    name: "tx/after",
    spec: {
      about: {
        title: "After a commit",
        noun: "reactions",
        summary: "React to nodes that were just written, with calls of your own.",
        at: "react",
      },
      contract: TxReactionSchema,
      cardinality: "list",
      combine: "all, independently, after the committing invocation settles",
      kernel: "registry",
      tier: "T3",
    },
  },
  viewKey: {
    name: "kb.views",
    spec: {
      about: {
        title: "Views as text",
        noun: "views",
        summary:
          "Name a view and say how it reads as text, so the CLI, docs and agents can show it.",
      },
      cardinality: "keyed",
      combine: "lookup by contribution id",
      kernel: ["registry", "server", "page"],
      tier: "T3",
      nameBy: "key.label",
    },
  },
  identity: {
    name: "identity.providers",
    spec: {
      about: {
        title: "Who is asking",
        noun: "identity providers",
        summary: "Say which person a request to the server comes from.",
        at: "arrive",
      },
      cardinality: "chain",
      combine: "first non-null answer",
      kernel: "server",
      tier: "T3",
    },
  },
  actionGuard: {
    name: "action/guard",
    spec: {
      about: {
        title: "Guards",
        noun: "guards",
        summary: "Allow, ask about or refuse a call, before it runs and again before it commits.",
        at: "decide",
      },
      cardinality: "list",
      combine: "strictest verdict",
      kernel: ["registry", "page"],
      tier: "T3",
    },
  },
  actionInterceptor: {
    name: "action/intercept",
    spec: {
      about: {
        title: "Interceptors",
        noun: "interceptors",
        summary: "Change what goes into a call before it runs, and what comes out after.",
        at: "shape",
      },
      cardinality: "chain",
      combine: "input in order, output in reverse",
      kernel: ["registry", "page"],
      tier: "T3",
    },
  },
  procedure: {
    name: "kb.procedures",
    spec: {
      about: {
        title: "Procedures",
        noun: "procedures",
        summary: "Offer a list of steps, each an action, that a person or an agent walks through.",
      },
      cardinality: "keyed",
      combine: "lookup by contribution id",
      kernel: ["registry", "server"],
      tier: "T3",
      nameBy: "title",
    },
  },
  migration: {
    name: "kb.migrations",
    spec: {
      about: {
        title: "Data migrations",
        noun: "migrations",
        summary: "Move the data your family owns to a new shape, previewed first and undoable.",
      },
      cardinality: "keyed",
      combine: "lookup by contribution id",
      kernel: ["registry", "server"],
      tier: "T3",
      nameBy: "title",
    },
  },
  action: {
    name: "kb.actions",
    spec: {
      about: {
        title: "Actions",
        noun: "actions",
        summary: "Add a verb that every surface can call: the CLI, the page, MCP and agents.",
        at: "run",
      },
      cardinality: "keyed",
      combine: "lookup by contribution id",
      kernel: ["registry", "server", "page"],
      tier: "T3",
      nameBy: "title",
    },
  },
  template: {
    name: "kb.templates",
    spec: {
      about: {
        title: "Document templates",
        noun: "templates",
        summary: "Turn a query's rows into the text of a generated document.",
      },
      cardinality: "keyed",
      combine: "lookup by contribution id",
      kernel: "registry",
      tier: "T3",
    },
  },
  contextReference: {
    name: "kb.context",
    spec: {
      about: {
        title: "What “this” means",
        noun: "context references",
        summary:
          "Let a call take an input from the open pane, such as the item selected in your view.",
        at: "arrive",
      },
      cardinality: "list",
      combine: "all in contribution order",
      kernel: ["registry", "server", "page"],
      tier: "T0",
      nameBy: "description",
    },
  },
  channel: {
    name: "kb.ui.channels",
    spec: {
      about: {
        title: "Live channels",
        noun: "channels",
        summary: "Hold a conversation of your own with open pages, over kb's one socket.",
      },
      cardinality: "keyed",
      combine: "lookup by contribution id",
      kernel: ["registry", "server"],
      tier: "T3",
    },
  },
  keyContext: {
    name: "ui.key-contexts",
    spec: {
      about: {
        title: "Key contexts",
        noun: "key contexts",
        summary: "Name a place that has keys of its own, such as an open canvas.",
      },
      cardinality: "keyed",
      combine:
        "one context per id, owned by the plugin that contributes it: the page's are offered every key first, so their chords are held in every context",
      kernel: ["registry", "page"],
      tier: "T0",
    },
  },
  keybinding: {
    name: "ui.keybindings",
    spec: {
      about: {
        title: "Key bindings",
        noun: "key bindings",
        summary: "Bind a chord to a command, on the page or in one key context.",
      },
      cardinality: "keyed",
      combine:
        "one binding per chord per context: the context owner's first, then load order; an overlapping or reserved chord is refused unless the binding replaces its holder",
      kernel: ["registry", "page"],
      tier: "T0",
      nameBy: "shortcut",
    },
  },
  valueKind: {
    name: "ui.value-kinds",
    spec: {
      about: {
        title: "Field value kinds",
        noun: "value kinds",
        summary: "Draw and edit the values of a field type, wherever a field is shown.",
        seen: { on: "/settings" },
      },
      cardinality: "keyed",
      combine: "lookup by field-type option",
      kernel: "page",
      tier: "T3",
      keyBy: "type",
      nameBy: "type",
    },
  },
  command: {
    name: "ui.commands",
    spec: {
      about: {
        title: "Commands",
        noun: "commands",
        summary: "Add a command to ⌘K and to a node's menu.",
      },
      cardinality: "list",
      combine: "node menu: by group, then order, then contribution order; ⌘K: by sys.command node",
      kernel: "page",
      tier: "T3",
      nameBy: "id",
    },
  },
  actionReview: {
    name: "ui.action-reviews",
    spec: {
      about: {
        title: "Approval reviews",
        noun: "approval reviews",
        summary: "Show a person the evidence for one action when they are asked to approve it.",
        seen: { how: "One shows when an action it is for asks you to approve it." },
      },
      cardinality: "list",
      combine: "all in contribution order",
      kernel: "page",
      tier: "T3",
      nameBy: "action",
    },
  },
  optionPreview: {
    name: "ui.option-previews",
    spec: {
      about: {
        title: "Option previews",
        noun: "option previews",
        summary: "Draw a small sample beside each option of one setting.",
        seen: { on: "/settings/appearance" },
      },
      cardinality: "keyed",
      combine: "lookup by option field",
      kernel: "page",
      tier: "T3",
      keyBy: "kind.field",
      nameBy: "kind.field",
    },
  },
  view: {
    name: "ui.views",
    spec: {
      about: {
        title: "Views",
        noun: "views",
        summary: "Draw nodes your own way: as a page, in a row, inline or as a preview.",
      },
      cardinality: "keyed",
      combine: "lookup by contribution id",
      kernel: "page",
      tier: "T3",
      nameBy: "key.label",
    },
  },
  route: {
    name: "ui.routes",
    spec: {
      about: {
        title: "Pages",
        noun: "pages",
        summary: "Give a view an address of its own, and say how its page is framed.",
      },
      cardinality: "chain",
      combine: "first matching route",
      kernel: "page",
      tier: "T3",
      nameBy: "view.label",
    },
  },
  sidebarSection: {
    name: "ui.sidebar",
    spec: {
      about: {
        title: "Sidebar sections",
        noun: "sidebar sections",
        summary: "Add a section to the sidebar, your way in to your own pages.",
      },
      cardinality: "list",
      combine: "ascending order",
      kernel: "page",
      tier: "T3",
    },
  },
  nodeSection: {
    name: "ui.node-sections",
    spec: {
      about: {
        title: "Node page sections",
        noun: "node page sections",
        summary: "Add a section under the outline of every node that has one of your tags.",
        seen: { how: "Open a node whose tag has one, such as a day: it is under the outline." },
      },
      cardinality: "list",
      combine: "those for a tag the node is, through what it extends, in ascending order",
      kernel: "page",
      tier: "T3",
      nameBy: "title",
    },
  },
  dock: {
    name: "ui.docks",
    spec: {
      about: {
        title: "Docks",
        noun: "docks",
        summary:
          "Add a tool window at the right edge, beside every page, with its button in the header.",
      },
      cardinality: "keyed",
      combine: "lookup by contribution id",
      kernel: "page",
      tier: "T3",
      nameBy: "label",
    },
  },
  overlay: {
    name: "ui.overlays",
    spec: {
      about: {
        title: "Overlays",
        noun: "overlays",
        summary: "Mount something once over the whole page, such as a popover host.",
        seen: {
          how: "An overlay lies over every page and shows itself when it has something to show.",
        },
      },
      cardinality: "list",
      combine: "mount all",
      kernel: "page",
      tier: "T3",
    },
  },
  backdrop: {
    name: "ui.backdrops",
    spec: {
      about: {
        title: "Page-head backdrops",
        noun: "page-head backdrops",
        summary: "Paint a scene behind a page's title.",
        seen: { on: "/" },
      },
      cardinality: "keyed",
      combine: "lookup by contribution id",
      kernel: "page",
      tier: "T3",
      nameBy: "key.label",
    },
  },
  backdropAction: {
    name: "ui.backdrop-actions",
    spec: {
      about: {
        title: "Backdrop actions",
        noun: "backdrop actions",
        summary: "Offer a button where a person double-clicks a page's backdrop.",
        seen: { on: "/", how: "Double-click the picture behind the page's title." },
      },
      cardinality: "keyed",
      combine: "lookup by contribution id",
      kernel: "page",
      tier: "T3",
      nameBy: "label",
    },
  },
  designSystem: {
    name: "ui.design-systems",
    spec: {
      about: {
        title: "Themes",
        noun: "design systems",
        summary: "Restyle the whole app: its colours, type, shape and art.",
        seen: { on: "/settings/appearance" },
      },
      cardinality: "keyed",
      combine: "lookup by contribution id",
      kernel: "page",
      tier: "T3",
      nameBy: "key.label",
    },
  },
} as const satisfies Readonly<Record<string, PointDefinition>>;
