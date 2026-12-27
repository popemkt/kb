import type { Meta, StoryObj } from "@storybook/react-vite";
import { Bullet } from "@kb/ui-sdk";
import { stubOutlineNode } from "./fixtures";

const noop = (): void => undefined;

const meta = {
  title: "Outline/Bullet",
  component: Bullet,
} satisfies Meta<typeof Bullet>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Leaf note — no children, no collapse affordance. */
export const Leaf: Story = {
  args: {
    node: stubOutlineNode({ id: "n1", text: "Leaf note" }),
    onClick: noop,
  },
};

/** Branch with children, collapsed. */
export const CollapsedBranch: Story = {
  args: {
    node: stubOutlineNode({
      id: "n2",
      text: "Branch",
      children: ["c1", "c2", "c3"],
      collapsed: true,
    }),
    collapsible: true,
    onClick: noop,
  },
};

/** Many tags divide the bullet equally from the center (DESIGN-RESKIN §1.8). */
export const MultiTag: Story = {
  args: {
    node: stubOutlineNode({
      id: "n.multi",
      text: "Three supertags",
      tags: [
        { id: "tag.todo", name: "todo", state: "live", color: "#8b5cf6" },
        { id: "tag.work", name: "work", state: "live", color: "#22c55e" },
        { id: "tag.urgent", name: "urgent", state: "live", color: "#ef4444" },
      ],
    }),
    onClick: noop,
  },
};

/** Same three tags, collapsed — the halo is where the split is legible. */
export const MultiTagCollapsed: Story = {
  args: {
    node: stubOutlineNode({
      id: "n.multi",
      text: "Three supertags",
      children: ["c1", "c2"],
      collapsed: true,
      tags: [
        { id: "tag.todo", name: "todo", state: "live", color: "#8b5cf6" },
        { id: "tag.work", name: "work", state: "live", color: "#22c55e" },
        { id: "tag.urgent", name: "urgent", state: "live", color: "#ef4444" },
      ],
    }),
    collapsible: true,
    onClick: noop,
  },
};

/** Live query node gets the query bullet glyph. */
export const QueryKind: Story = {
  args: {
    node: stubOutlineNode({
      id: "n3",
      text: "Live query",
      props: { "sys.f.query": [{ t: "str", v: "[:find ?id :where [?n :node/id ?id]]" }] },
    }),
    collapsible: true,
    onClick: noop,
  },
};

/** `kindOverride` forces the media glyph regardless of node shape. */
export const MediaOverride: Story = {
  args: {
    node: stubOutlineNode({ id: "n.media", text: "Photo" }),
    kindOverride: "media",
    onClick: noop,
  },
};
