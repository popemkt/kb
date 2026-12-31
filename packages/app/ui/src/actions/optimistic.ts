import type { ActionReceipt, ActionRequest } from "@kb/contracts";
import type { PlannedMutation } from "@/actions/plan";
import { toast, failureText } from "@kb/ui-sdk";
import {
  commitLocal,
  type Invoked,
  invokeCoalesced,
  invokeSettled,
  type LocalCommitChange,
  type PushHow,
  type RefusalWords,
  sayRefused,
  sayRestored,
} from "@/session/runtime";
import { useGraphStore } from "@/stores/graph.store"; // GAP [[01M1RXMRB7AZB7DPFR6XBPBKQ9]]

export type RunOptimisticResult = {
  ok: boolean;
  /** Why a write was refused, as the person is told. */
  refused?: string;
  focusId?: string;
  focusCursor?: number;
  /** The row instance the plan's focus names, when it names one. */
  focusInstanceKey?: string;
  /**
   * Each write's output, in order, when every one succeeded: a run of node
   * writes is one write (`oneWrite`), answering as one `node.batch`.
   */
  outputs?: unknown[];
  /** Each atomic local store commit this plan made, in order. */
  commits?: readonly LocalCommitChange[];
  /** Whether the server took every write, once it has answered. */
  confirmed?: Promise<boolean>;
};

/** The actions a batch of node writes is made of (DESIGN.md → Batches of writes). */
const BATCH_PARTS: ReadonlySet<string> = new Set([
  "node.add",
  "node.update",
  "node.delete",
  "node.restore",
  "node.putBack",
  "field.define",
  "tag.define",
]);

/**
 * `actions` as the writes they are (DESIGN-UI.md → Outline editor, "A
 * selection is a range of rows"): each run of several node writes is one
 * `node.batch` call, so the commit takes or refuses it whole. An action a
 * batch cannot carry is sent as it is, in its place.
 */
export function oneWrite(actions: readonly ActionRequest[]): ActionRequest[] {
  const out: ActionRequest[] = [];
  let run: ActionRequest[] = [];
  const flush = (): void => {
    if (run.length > 1) {
      out.push({
        id: "node.batch",
        input: { calls: run.map((action) => ({ action: action.id, input: action.input })) },
      });
    } else out.push(...run);
    run = [];
  };
  for (const action of actions) {
    if (BATCH_PARTS.has(action.id)) {
      run.push(action);
      continue;
    }
    flush();
    out.push(action);
  }
  flush();
  return out;
}

export interface WriteHow extends PushHow {
  /** The run it is one of (typed text, a document's edits), which is sent as its last. */
  readonly run?: string;
}

/** Make one write as the page does: here, then on the server, when the page has one. */
export async function writeHere(
  action: ActionRequest,
  { run, ...how }: WriteHow = {},
): Promise<Invoked> {
  if (useGraphStore.getState().loadSource === "api")
    return run === undefined ? invokeSettled(action, how) : invokeCoalesced(action, run, how);
  const { receipt, commits } = await commitLocal(action);
  return { receipt, settled: Promise.resolve(receipt), commits };
}

/**
 * Run the canonical actions locally, as one write (`oneWrite`), after what
 * brings the places they file in back, which is then said; the browser
 * runtime owns ordered push. `words` says a refusal, here or by the server
 * later, in place of the usual ones, or that nothing is said of it here.
 */
export async function runOptimistic(
  plan: PlannedMutation & { history?: ActionRequest["history"] },
  words?: RefusalWords,
): Promise<RunOptimisticResult> {
  const replies: Promise<ActionReceipt>[] = [];
  const commits: LocalCommitChange[] = [];
  const write = async (action: ActionRequest): Promise<ActionReceipt> => {
    const invoked = await writeHere(plan.history ? { ...action, history: plan.history } : action, {
      words,
    });
    if (invoked.commits !== undefined) commits.push(...invoked.commits);
    replies.push(invoked.settled);
    return invoked.receipt;
  };

  const first = [...(plan.first?.values() ?? [])];
  const outputs: unknown[] = [];
  for (const action of oneWrite([...first.map((back) => back.action), ...plan.actions])) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- plans are deliberately ordered (split and merge depend on prior writes)
    const receipt = await write(action);
    if (receipt.status === "failed") {
      const said = words?.(receipt) ?? null;
      if (words === undefined) sayRefused(receipt, action.input);
      else if (said !== null) toast(said);
      return { ok: false, refused: said ?? failureText(receipt) };
    }
    outputs.push(receipt.output);
  }
  sayRestored(first.flatMap(({ restored }) => restored ?? []));

  return {
    ok: true,
    focusId: plan.focusId,
    focusCursor: plan.focusCursor,
    focusInstanceKey: plan.focusInstanceKey,
    outputs,
    commits,
    confirmed: Promise.all(replies).then((receipts) =>
      receipts.every((receipt) => receipt.status === "succeeded"),
    ),
  };
}
