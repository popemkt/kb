/** Where a finger writes, the keys over its keyboard; no other page loads them (`text-keys-row.tsx`). */
import { deferred, useEditedText, useNothingHovers } from "@kb/ui-sdk";
import { useArrangingKeys } from "./text-keys-arranging";

const Row = deferred(() => import("./text-keys-row").then(({ TextKeysRow }) => TextKeysRow));
const Editor = deferred(() =>
  import("./text-keys-editor").then(({ TextKeysEditor }) => TextKeysEditor),
);

/** The keys, while a text of the outline is edited and a finger is what presses. */
export function TextKeys() {
  const byFinger = useNothingHovers();
  const text = useEditedText();
  const arranging = useArrangingKeys((session) => session !== null);
  if (arranging) return <Editor />;
  return byFinger && text !== null ? <Row text={text} /> : null;
}
