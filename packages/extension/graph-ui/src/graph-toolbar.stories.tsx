import type { Meta, StoryObj } from "@storybook/react-vite";
import { GraphToolbar } from "./graph-toolbar";
import { Force2dView, TreeView } from "@kb/graph";
import type { GraphCameraControls } from "./graph-camera-controls";
import type { GraphSearch } from "./graph-search";

const FORCE2D = Force2dView.renderer.capabilities;
const TREE = TreeView.renderer.capabilities;

const noopControls: GraphCameraControls = {
  fit: () => {},
  zoomIn: () => {},
  zoomOut: () => {},
  reset: () => {},
  focusNode: () => {},
};

const search: GraphSearch = {
  open: false,
  query: "",
  found: 0,
  count: "",
  inputRef: { current: null },
  show: () => {},
  type: () => {},
  step: () => {},
  close: () => {},
};

const meta = {
  title: "Graph/GraphToolbar",
  component: GraphToolbar,
  args: { compact: false },
} satisfies Meta<typeof GraphToolbar>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Idle: Story = {
  args: {
    capabilities: FORCE2D,
    controls: noopControls,
    selectedNodeId: null,
    search,
  },
};

export const WithSelection: Story = {
  args: {
    capabilities: FORCE2D,
    controls: noopControls,
    selectedNodeId: "n.a",
    search,
  },
};

/** Searching: the box, and which match the person is at. */
export const Searching: Story = {
  args: {
    capabilities: FORCE2D,
    controls: noopControls,
    selectedNodeId: "n.a",
    search: { ...search, open: true, query: "al", found: 10, count: "3 of 10" },
  },
};

/** Searching in a compact frame: the box has the row to itself. */
export const SearchingCompact: Story = {
  args: { ...Searching.args, compact: true },
};

/** Tree renderer: fewer capabilities (no focus, no dim). */
export const TreePartial: Story = {
  args: {
    capabilities: TREE,
    controls: noopControls,
    selectedNodeId: null,
    search,
  },
};

/** No renderer camera yet — every control disabled with a reason, never a no-op. */
export const EmptyGraph: Story = {
  args: {
    capabilities: FORCE2D,
    controls: null,
    selectedNodeId: null,
    search,
  },
};
