/** Where a finger writes, the keys over its keyboard; no other page loads them (`text-keys-row.tsx`). */
import { deferred, useEditedText, useNothingHovers } from "@kb/ui-sdk";

const Row = deferred(() => import("./text-keys-row").then(({ TextKeysRow }) => TextKeysRow));

/** The keys, while a text of the outline is edited and a finger is what presses. */
export function TextKeys() {
  const byFinger = useNothingHovers();
  const text = useEditedText();
  return byFinger && text !== null ? <Row text={text} /> : null;
}
