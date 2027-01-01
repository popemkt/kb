import { useEffect, useState } from "react";
import { browserHost, Button, type NodeSectionProps } from "@kb/ui-sdk";
import { count } from "./question";
import { changesFor, update } from "./changes";

/** The graph rests this long before it is asked what waits: a word being typed is many writes. */
const REST_MS = 600;

const NONE = { affected: 0, locked: 0 };

/** How many nodes with tag `id` wait for its template, as the graph stands, and how many are locked. */
function useWaiting(id: string): typeof NONE {
  const [answer, setAnswer] = useState({ id, ...NONE });
  useEffect(() => {
    let asked: ReturnType<typeof setTimeout> | undefined;
    const ask = () => {
      clearTimeout(asked);
      const mine = setTimeout(() => {
        // With no answer (no server just now) what was last known stands.
        changesFor({ tag: id })
          .then(
            ({ affected, blocked }) =>
              asked === mine && setAnswer({ id, affected, locked: blocked?.length ?? 0 }),
          )
          .catch(() => undefined);
      }, REST_MS);
      asked = mine;
    };
    ask();
    const stop = browserHost().graph.subscribe(ask);
    return () => {
      stop();
      clearTimeout(asked);
      asked = undefined;
    };
  }, [id]);
  return answer.id === id ? answer : NONE;
}

/** Beside the section's title, while nodes that have the tag already wait for a change of its template. */
export function TemplateUpdate({ id }: NodeSectionProps) {
  const { affected, locked } = useWaiting(id);
  if (affected + locked === 0) return null;
  return (
    <Button onClick={() => void update(browserHost().writes, { tag: id })}>
      {affected ? "Update " + count(affected, "note") : "See " + count(locked, "locked note")}
    </Button>
  );
}
