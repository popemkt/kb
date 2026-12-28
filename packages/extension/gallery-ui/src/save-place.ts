/**
 * Where the gallery files what the page keeps, asked for as the write is made:
 * its `save into`, which comes out of Trash if it is there (DESIGN.md →
 * Removal, "A place kb chooses is never in Trash"), or null for the top level,
 * where a place that could not come out leaves it too. A picture the server
 * fetches is filed by the server, which finds the place the same way.
 */
import { saveIntoOf } from "@kb/gallery";
import { extensionNodeId } from "@kb/model";
import { browserHost } from "@kb/ui-sdk";

export async function savePlace(): Promise<string | null> {
  const { schema, writes } = browserHost();
  const into = saveIntoOf(schema().get(extensionNodeId("gallery")));
  return into !== null && (await writes.readyPlace(into)) ? into : null;
}
