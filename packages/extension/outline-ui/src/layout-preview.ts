import { type ReactNode, createContext, useContext, useSyncExternalStore } from "react";
import type { PlacementChange, Place } from "./row-layout";

export type Preview = {
  readonly target: string;
  /** A part of the row `on`, as something to take hold of. */
  readonly handle: (
    on: string,
    part: { readonly id: string; readonly place: Place; readonly quiet: boolean },
    content: ReactNode,
  ) => ReactNode;
  readonly subscribe: (refresh: () => void) => () => void;
  readonly read: (id: string) => PlacementChange | undefined;
};

export const PreviewContext = createContext<Preview | null>(null);
const idle = () => () => {};

export function usePreview(id: string, accepts: (move: PlacementChange) => boolean) {
  const preview = useContext(PreviewContext);
  return useSyncExternalStore(
    preview?.subscribe ?? idle,
    () => {
      const move = preview?.read(id);
      return move && accepts(move) ? move : undefined;
    },
    () => undefined,
  );
}
