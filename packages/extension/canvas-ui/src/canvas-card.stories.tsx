import type { Meta, StoryObj } from "@storybook/react-vite";
import { TextCard } from "./canvas-card";
import type { CanvasTextNode } from "@kb/canvas";
import type { CardHold } from "./canvas-card-frame";

const noop = (): void => undefined;
const hold = (selected: boolean): CardHold => ({
  selected,
  onSelect: noop,
  onMoveStart: noop,
  onResizeStart: noop,
  onRotateStart: noop,
  onPortDown: noop,
});

function textCard(
  partial: Partial<CanvasTextNode> & Pick<CanvasTextNode, "id" | "text">,
): CanvasTextNode {
  return {
    type: "text",
    x: 0,
    y: 0,
    width: 200,
    height: 80,
    ...partial,
  };
}

/** KbNodeCard is store-coupled — covered by canvas component tests, not stories. */
const meta = {
  title: "Canvas/TextCard",
  component: TextCard,
} satisfies Meta<typeof TextCard>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Idle: Story = {
  args: {
    card: textCard({ id: "c1", text: "Sticky note" }),
    hold: hold(false),
    onChange: noop,
    box: { left: 0, top: 0, width: 200, height: 80 },
    projection: "2d",
    editing: false,
    onEdit: noop,
  },
};

export const Selected: Story = {
  args: {
    card: textCard({ id: "c2", text: "Selected card" }),
    hold: hold(true),
    onChange: noop,
    box: { left: 0, top: 0, width: 200, height: 80 },
    projection: "2d",
    editing: false,
    onEdit: noop,
  },
};

export const Empty: Story = {
  args: {
    card: textCard({ id: "c3", text: "" }),
    hold: hold(false),
    onChange: noop,
    box: { left: 0, top: 0, width: 200, height: 80 },
    projection: "2d",
    editing: false,
    onEdit: noop,
  },
};
