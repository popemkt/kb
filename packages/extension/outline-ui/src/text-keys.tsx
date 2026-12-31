/** Where a finger writes, the keys over its keyboard; no other page loads them (`text-keys-dock.ts`). */
import { deferred, useEditedText, useNothingHovers } from "@kb/ui-sdk";
import { useArrangingKeys } from "./text-keys-arranging";

const Dock = deferred(() => import("./text-keys-dock").then(({ TextKeysDock }) => TextKeysDock));

/** The keys, while a text of the outline is edited and a finger is what presses. */
export function TextKeys() {
  const byFinger = useNothingHovers();
  const text = useEditedText();
  const arranging = useArrangingKeys((session) => session !== null);
  return arranging || (byFinger && text !== null) ? <Dock text={arranging ? null : text} /> : null;
}
