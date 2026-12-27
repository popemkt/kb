import type { CSSProperties } from "react";
import type { RefState } from "@kb/model";
import { refStateLook } from "../lib/ref-state";

/**
 * The name of a node a surface points at, drawn by the surface itself: a
 * value, a tag's chip, a heading, a pinned row. It wears the state of what
 * it names as a `[[ref]]` pill does (`lib/ref-state.ts`), so no surface has
 * a look of its own for a deleted node, and says nothing more of a live one.
 */
export function RefName({
  name,
  state,
  className,
  style,
}: {
  /** What it reads as (`refNameIn`). */
  name: string;
  /** The state of the node it names (`refStateIn`). */
  state: RefState;
  className?: string | undefined;
  /** An ink of its own, where the page's is not what it stands on: a canvas card's. */
  style?: CSSProperties | undefined;
}) {
  const { attrs, said } = refStateLook(state, name);
  return (
    <span className={className} style={style} {...attrs}>
      {name}
      {said !== "" && <span className="sr-only">{said}</span>}
    </span>
  );
}
