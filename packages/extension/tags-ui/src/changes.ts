/** What the template's commands and its section do: read what waits, ask, and write. */
import { TemplateChanges } from "@kb/tags";
import { browserHost, failureText, type PageWrites, toast, wordsOf } from "@kb/ui-sdk";
import { usePreview } from "./template";

async function act(body: () => Promise<void>) {
  try {
    await body();
  } catch (cause) {
    toast(wordsOf(cause));
  }
}

async function call(verb: string, input: unknown) {
  const answer = await browserHost().invoke("ext.tags." + verb, input);
  if (answer.status === "failed") throw new Error(failureText(answer));
  return answer.output;
}

type Scope = { tag: string } | { node: string };

export const changesFor = async (scope: Scope) =>
  TemplateChanges.parse(await call("preview", scope));

export function update(writes: PageWrites, scope: Scope) {
  return act(async () => {
    const expected = await changesFor(scope);
    if (!expected.affected && !expected.blocked) {
      toast("Already up to date.", "info");
      return;
    }
    usePreview.setState({
      expected,
      apply: !expected.affected
        ? null
        : () =>
            act(async () => {
              await writes.writeAction("ext.tags.update", { ...scope, expected });
            }),
    });
  });
}

export function add(writes: PageWrites, tag: string, from: string) {
  return act(async () => {
    if (!(await writes.writeAction("ext.tags.template", { tag, from }))) return;
    toast("Added to the template.", "info");
  });
}
