import type { TemplateChanges } from "@kb/tags";

export const count = (n: number, noun: string) => n + " " + noun + (n === 1 ? "" : "s");

export function question({
  filled,
  added,
  changed,
  removed,
  affected,
  blocked,
}: ReturnType<typeof TemplateChanges.parse>) {
  const list = new Intl.ListFormat("en-GB");
  let suffix = "";
  if (blocked && blocked.length) {
    const locked =
      list.format(blocked.map(({ text, id }) => text.trim() || id)) +
      (blocked.length === 1 ? " is locked" : " are locked");
    if (!affected) return locked + ", so there is nothing to update.";
    suffix =
      " " + locked + (blocked.length === 1 ? " and stays as it is." : " and stay as they are.");
  }
  const actions: string[] = [];
  function include(verb: string, n: number) {
    if (n) actions.push(verb + " " + (actions.length ? n : count(n, "row")));
  }
  include("add", added);
  include("change", changed);
  include("delete", removed);
  if (filled) actions.push("fill in " + count(filled, "field"));
  const prep = filled ? "on" : actions.length > 1 || changed > 0 ? "in" : added ? "to" : "from";
  const words = list.format(actions);
  return (
    words.charAt(0).toUpperCase() +
    words.slice(1) +
    " " +
    prep +
    " " +
    count(affected, "note") +
    "?" +
    suffix
  );
}
