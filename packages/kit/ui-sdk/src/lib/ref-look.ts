/**
 * How references written in text read in a schema (`RefLook`): their name
 * (`mentionReading`, DESIGN.md → Display text), the state of what they name
 * (`refStateIn`), and the ink the tag colours give them (`refInkIn`). One look per
 * schema, so a memo keyed on it survives until the graph changes.
 */
import { mentionReading } from "@kb/model";
import type { RefLook } from "./md-edit";
import { refStateIn } from "./contextual-ref";
import type { SchemaIndex } from "./schema";
import { refInkIn } from "./tag-color";

const looks = new WeakMap<SchemaIndex, RefLook>();

/** The look of references in text into `schema`. */
export function refLookOf(schema: SchemaIndex): RefLook {
  const cached = looks.get(schema);
  if (cached !== undefined) return cached;
  const nodeOf = (id: string) => schema.get(id);
  const look: RefLook = {
    read: (mention) => {
      const { name, words } = mentionReading(mention, nodeOf);
      return { name, state: words ? "words" : refStateIn(schema, mention.id) };
    },
    ink: (id) => refInkIn(schema, id),
  };
  looks.set(schema, look);
  return look;
}
