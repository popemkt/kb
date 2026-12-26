import { parseCanvasDoc, type CanvasDoc } from "@kb/canvas";
import { testBrowserHost, type TestBrowserHost } from "@kb/ui-test-kit";

/** A test host, and every document a canvas wrote through it, oldest first. */
export function canvasHost(): { readonly host: TestBrowserHost; readonly written: CanvasDoc[] } {
  const host = testBrowserHost();
  const written: CanvasDoc[] = [];
  const { writeDocument } = host.writes;
  return {
    written,
    host: {
      ...host,
      writes: {
        ...host.writes,
        writeDocument: (write) => {
          written.push(parseCanvasDoc(String(write.to.v)));
          return writeDocument(write);
        },
      },
    },
  };
}
