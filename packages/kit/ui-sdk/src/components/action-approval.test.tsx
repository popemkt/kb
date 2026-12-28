import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Window } from "happy-dom";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { ActionInvocation } from "@kb/contracts";
import type { ActionReview, ApprovalView } from "../lib/action-review";
import { ActionApproval } from "./action-approval";
import { ActionReviewDialog } from "./action-review-dialog";
import { SandboxApprovalCard } from "./sandbox-approval-card";

const contributions = vi.hoisted(() => ({ rows: [] as { id: string; value: ActionReview }[] }));
vi.mock("../lib/plugins.ts", () => ({ useContributions: () => contributions.rows }));
let dom: Window;
let container: HTMLDivElement;
let root: Root;
const invocation: ActionInvocation = {
  id: "sandbox.trust",
  actor: "script",
  input: { digest: "synthetic" },
};

beforeAll(() => {
  dom = new Window();
  Object.assign(globalThis, {
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
});
beforeEach(() => {
  contributions.rows = [];
  container = dom.document.createElement("div") as unknown as HTMLDivElement;
  dom.document.body.appendChild(container as unknown as never);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});
function button(label: string) {
  const found = [...container.querySelectorAll("button")].find(
    (item) => item.textContent === label,
  );
  if (found === undefined) throw new Error(`missing ${label}`);
  return found;
}
const answers = () => [...container.querySelectorAll("button")].map((each) => each.textContent);

it("offers no approval while evidence loads, but an explicit decline remains available", async () => {
  const reading = Promise.withResolvers<ApprovalView | null>();
  contributions.rows = [
    { id: invocation.id, value: { action: invocation.id, read: () => reading.promise } },
  ];
  const answer = vi.fn();
  await act(async () => root.render(<ActionApproval invocation={invocation} answer={answer} />));
  expect(answers()).toEqual(["Decline"]);
  await act(async () => button("Decline").click());
  expect(answer).toHaveBeenCalledExactlyOnceWith(false, invocation);
  await act(async () =>
    reading.resolve({ content: <p>Exact pinned source</p>, approveLabel: "Trust this digest" }),
  );
  expect(container.textContent).toContain("Exact pinned source");
  expect(button("Trust this digest").disabled).toBe(false);
});

it("the script approval card uses the same evidence and sends the person's affirmative answer", async () => {
  contributions.rows = [
    {
      id: invocation.id,
      value: {
        action: invocation.id,
        read: () =>
          Promise.resolve({
            content: <p>Reviewed file digest</p>,
            approveLabel: "Trust this digest",
          }),
      },
    },
  ];
  const answer = vi.fn();
  await act(async () => root.render(<SandboxApprovalCard asking={{ invocation, answer }} />));
  expect(container.textContent).toContain("Reviewed file digest");
  await act(async () => button("Trust this digest").click());
  expect(answer).toHaveBeenCalledExactlyOnceWith(true, invocation);
});

it("failed review cannot fall back to generic approval, and an older response cannot unlock a new input", async () => {
  const older = Promise.withResolvers<ApprovalView | null>();
  const newer = Promise.withResolvers<ApprovalView | null>();
  const read = vi.fn().mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
  contributions.rows = [{ id: invocation.id, value: { action: invocation.id, read } }];
  const answer = vi.fn();
  await act(async () => root.render(<ActionApproval invocation={invocation} answer={answer} />));
  await act(async () =>
    root.render(
      <ActionApproval
        invocation={{ ...invocation, input: { digest: "replacement" } }}
        answer={answer}
      />,
    ),
  );
  await act(async () =>
    older.resolve({ content: <p>Obsolete review</p>, approveLabel: "Trust this digest" }),
  );
  expect(container.textContent).not.toContain("Obsolete review");
  expect(answers()).toEqual(["Decline"]);
  await act(async () => newer.reject(new Error("Source changed while reading")));
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Source changed");
  expect(answers()).toEqual(["Decline"]);
  expect(answer).not.toHaveBeenCalled();
});

it("inputs a review does not describe retain the generic action review", async () => {
  contributions.rows = [
    { id: invocation.id, value: { action: invocation.id, read: () => Promise.resolve(null) } },
  ];
  await act(async () => root.render(<ActionApproval invocation={invocation} answer={() => {}} />));
  expect(container.textContent).toContain("synthetic");
  expect(button("Approve once").disabled).toBe(false);
});

it("asks matching readers in order and uses the first review that describes the input", async () => {
  const later = vi.fn(() =>
    Promise.resolve({
      content: <p>Exact shortcut content</p>,
      approveLabel: "Confirm this override",
    }),
  );
  const unused = vi.fn(() => Promise.resolve(null));
  contributions.rows = [
    { id: "extensions", value: { action: invocation.id, read: () => Promise.resolve(null) } },
    { id: "shortcuts", value: { action: invocation.id, read: later } },
    { id: "unused", value: { action: invocation.id, read: unused } },
  ];
  await act(async () => root.render(<ActionApproval invocation={invocation} answer={() => {}} />));
  expect(container.textContent).toContain("Exact shortcut content");
  expect(button("Confirm this override").disabled).toBe(false);
  expect(later).toHaveBeenCalledExactlyOnceWith(invocation);
  expect(unused).not.toHaveBeenCalled();
});

it("a failed matching reader cannot fall through to another review", async () => {
  const later = vi.fn(() =>
    Promise.resolve({ content: <p>Wrong review</p>, approveLabel: "Approve" }),
  );
  contributions.rows = [
    {
      id: "failed",
      value: { action: invocation.id, read: () => Promise.reject(new Error("Stale input")) },
    },
    { id: "later", value: { action: invocation.id, read: later } },
  ];
  await act(async () => root.render(<ActionApproval invocation={invocation} answer={() => {}} />));
  expect(container.textContent).toContain("Stale input");
  expect(answers()).toEqual(["Decline"]);
  expect(later).not.toHaveBeenCalled();
});

it("a dialog keeps the answer in its footer, and gives the keyboard back as it closes", async () => {
  contributions.rows = [
    {
      id: invocation.id,
      value: {
        action: invocation.id,
        read: () => Promise.resolve({ content: <p>What goes</p>, approveLabel: "Do it" }),
      },
    },
  ];
  const answer = vi.fn();
  const draw = (open: boolean) =>
    act(async () =>
      root.render(
        <>
          <button type="button">Opener</button>
          {open && (
            <ActionReviewDialog
              title="Review"
              invocation={invocation}
              answer={answer}
              close={() => {}}
            />
          )}
        </>,
      ),
    );
  await draw(false);
  button("Opener").focus();
  await draw(true);
  expect(dom.document.activeElement).toBe(button("Cancel"));
  const evidence = [...container.querySelectorAll("p")].find((p) => p.textContent === "What goes");
  expect(evidence?.parentElement?.contains(button("Do it"))).toBe(false);
  await act(async () => button("Cancel").click());
  expect(answer).toHaveBeenCalledExactlyOnceWith(false, invocation);
  await draw(false);
  expect(dom.document.activeElement).toBe(button("Opener"));
});

it("an approval is of the call as it was shown, and one with nothing left to do is only declined", async () => {
  const shown: ActionInvocation = { ...invocation, input: { digest: "as shown" } };
  const view = { content: <p>What goes</p>, destroys: true, invocation: shown };
  let approveLabel: string | null = "Destroy it";
  const read = () => Promise.resolve({ ...view, approveLabel });
  contributions.rows = [{ id: invocation.id, value: { action: invocation.id, read } }];
  const answer = vi.fn();
  const draw = (asked: ActionInvocation) =>
    act(async () => root.render(<ActionApproval invocation={asked} answer={answer} />));
  await draw(invocation);
  await act(async () => button("Destroy it").click());
  expect(answer).toHaveBeenCalledExactlyOnceWith(true, shown);
  approveLabel = null;
  await draw({ ...invocation });
  expect(answers()).toEqual(["Decline"]);
});

it("an answer that leaves the question open puts the keyboard on the declining button", async () => {
  const answer = vi.fn(() => Promise.reject(new Error("It was refused")));
  await act(async () => root.render(<ActionApproval invocation={invocation} answer={answer} />));
  button("Approve once").focus();
  await act(async () => button("Approve once").click());
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("It was refused");
  expect(dom.document.activeElement).toBe(button("Decline"));
});

it("an answer that comes back late leaves the keyboard where the person has it by then", async () => {
  const late = Promise.withResolvers<void>();
  await act(async () =>
    root.render(
      <>
        <input />
        <ActionApproval invocation={invocation} answer={() => late.promise} />
      </>,
    ),
  );
  button("Approve once").focus();
  await act(async () => button("Approve once").click());
  container.querySelector("input")?.focus();
  await act(async () => late.reject(new Error("It was refused")));
  expect(dom.document.activeElement.tagName).toBe("INPUT");
});

it("a dialog is seen once it is read, and asked again it keeps what it shows until that is read anew", async () => {
  const reads = [
    Promise.withResolvers<ApprovalView | null>(),
    Promise.withResolvers<ApprovalView | null>(),
  ];
  const read = vi.fn();
  for (const { promise } of reads) read.mockReturnValueOnce(promise);
  contributions.rows = [{ id: invocation.id, value: { action: invocation.id, read } }];
  function Asking() {
    const [call, setCall] = useState(invocation);
    const again = () => setCall({ ...invocation });
    return <ActionReviewDialog title="Review" invocation={call} answer={again} close={() => {}} />;
  }
  const isLate = () => container.querySelector('[role="dialog"]')?.classList.contains("kb-late");
  await act(async () => root.render(<Asking />));
  expect(isLate()).toBe(true);
  expect(dom.document.activeElement).toBe(button("Cancel"));
  await act(async () => reads[0]?.resolve({ content: <p>Three go</p>, approveLabel: "Do it" }));
  expect(isLate()).toBe(false);
  button("Do it").focus();
  await act(async () => button("Do it").click());
  // Asked again: nothing of it has gone, and it cannot be approved until it is read.
  expect(container.textContent).toContain("Three go");
  expect(isLate()).toBe(false);
  expect(button("Do it").disabled).toBe(true);
  expect(dom.document.activeElement).toBe(button("Cancel"));
  await act(async () => reads[1]?.resolve({ content: <p>Two go</p>, approveLabel: "Do it" }));
  expect(container.textContent).not.toContain("Three go");
  expect(container.textContent).toContain("Two go");
  expect(button("Do it").disabled).toBe(false);
});
