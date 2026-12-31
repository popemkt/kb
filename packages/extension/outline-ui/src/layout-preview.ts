import { type ReactNode, createContext, useContext, useSyncExternalStore } from "react";
import type { PlacementChange, Place } from "./row-layout";

export type Preview = {
  readonly target: string;
  readonly handle: (id: string, place: Place, content: ReactNode, quiet: boolean) => ReactNode;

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
