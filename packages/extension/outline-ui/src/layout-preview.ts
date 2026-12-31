import { type ReactNode, createContext, useContext, useSyncExternalStore } from "react";
import type { PlacementChange, Place } from "./row-layout";

export type Preview = {
  readonly handle: (id: string, place: Place, content: ReactNode) => ReactNode;

  readonly subscribe: (refresh: () => void) => () => void;
  readonly read: (id: string) => PlacementChange | undefined;
};

export const PreviewContext = createContext<Preview | null>(null);
const idle = () => () => {};

export function usePreview(id: string) {
  const preview = useContext(PreviewContext);
  return useSyncExternalStore(preview?.subscribe ?? idle, () => preview?.read(id));
}
