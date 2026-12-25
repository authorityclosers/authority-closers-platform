// @vitest-environment happy-dom
import { act, type AnchorHTMLAttributes, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...props
  }: AnchorHTMLAttributes<HTMLAnchorElement> & {
    href: string;
    children: ReactNode;
  }) => (
    <a {...props} href={href}>
      {children}
    </a>
  ),
}));

import type { LeadEvent } from "./leads-client";
import { History } from "./lead-sheet";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const note = (day: number): LeadEvent =>
  ({
    kind: "note",
    at: `2026-11-${String(day).padStart(2, "0")}T09:30:00Z`,
    actor_name: "Kavya Fictional",
    note: `Note ${day}`,
  }) as LeadEvent;
// Newest first, as the lead's history comes.
const events = [9, 8, 7, 6, 5].map(note);
const rows = () => host.querySelectorAll('li[data-kind="note"]').length;
const more = () =>
  [...host.querySelectorAll("button")].find((button) =>
    /^See (more|less)$/.test(button.textContent ?? ""),
  );

// Dipak's bug 198 (10 Nov 2026): the history made the lead page look full. The
// three newest show, then See more opens the rest.
it("shows the three newest, then See more opens all of them", async () => {
  await act(async () => root.render(<History events={events} shown={3} />));
  expect(rows()).toBe(3);
  expect(host.textContent).toContain("Note 9");
  expect(host.textContent).not.toContain("Note 6");
  expect(more()?.textContent).toBe("See more");
  expect(more()?.getAttribute("aria-expanded")).toBe("false");
  await act(async () => more()?.click());
  expect(rows()).toBe(5);
  expect(more()?.textContent).toBe("See less");
  // See less folds the extra lines away first (owner, live bench, 12 Dec 2026).
  await act(async () => more()?.click());
  await act(async () => {
    await new Promise((done) => setTimeout(done, 700));
  });
  expect(rows()).toBe(3);
});

it("has no See more with three or fewer, and opens to a line it's asked to show", async () => {
  await act(async () =>
    root.render(<History events={events.slice(0, 3)} shown={3} />),
  );
  expect(rows()).toBe(3);
  expect(more()).toBeUndefined();
  // Opened from My work at an older line: everything shows, so it can be lit.
  await act(async () =>
    root.render(<History events={events} shown={3} focusAt={events[4].at} />),
  );
  expect(rows()).toBe(5);
});

// Your own rows say "You", as Assigned to does over them (22 Dec 2026); the
// same rows keep the name for everybody else.
it("says You for what the viewer did, and the name for a teammate", async () => {
  const mine = { ...note(9), actor_person_id: "p1" } as LeadEvent;
  const theirs = { ...note(8), actor_person_id: "p2" } as LeadEvent;
  await act(async () =>
    root.render(<History events={[mine, theirs]} me="p1" shown={3} />),
  );
  const said = [...host.querySelectorAll('li[data-kind="note"]')].map(
    (row) => row.textContent ?? "",
  );
  expect(said[0]).toContain("You added a note");
  expect(said[1]).toContain("Kavya Fictional added a note");
  await act(async () =>
    root.render(<History events={[mine]} me="p2" shown={3} />),
  );
  expect(host.textContent).toContain("Kavya Fictional added a note");
});

// An owner comes as a name alone: it is "you" on the viewer's own lead only.
it("says a lead of the viewer's was assigned to you, and why in the same words", async () => {
  const given = {
    kind: "assigned",
    at: "2026-11-09T09:30:00Z",
    owner_name: "Kavya Fictional",
    allocation_reason: "0 open leads (fewest)",
  } as LeadEvent;
  const task = {
    kind: "task",
    at: "2026-11-09T09:20:00Z",
    task_action: "reassigned",
    task_kind: "call_back",
    owner_name: "Kavya Fictional",
  } as LeadEvent;
  await act(async () =>
    root.render(
      <History events={[given, task]} me="p1" mine="Kavya Fictional" />,
    ),
  );
  expect(host.textContent).toContain("Assigned to you");
  expect(host.textContent).toContain(
    "Picked automatically because you had the fewest open leads.",
  );
  expect(host.textContent).toContain(
    "The task “Call back” went to you with the lead",
  );
  await act(async () =>
    root.render(<History events={[given, task]} me="p1" />),
  );
  expect(host.textContent).toContain("Assigned to Kavya Fictional");
  expect(host.textContent).toContain("because they had the fewest open leads.");
});

// 25 Dec 2026: a phone keeps why the lead went to them behind a tap on the
// line; the time stays beside it.
it("opens why the lead was picked at a tap on its line", async () => {
  const given = {
    kind: "assigned",
    at: "2026-11-09T09:30:00Z",
    owner_name: "Kavya Fictional",
    allocation_reason: "0 open leads (fewest)",
  } as LeadEvent;
  await act(async () => root.render(<History events={[given, note(8)]} />));
  const taps = host.querySelectorAll<HTMLButtonElement>(
    '[data-sx-feature="lead_history_why_picked"]',
  );
  expect(taps.length).toBe(1);
  const why = document.getElementById(taps[0].getAttribute("aria-controls")!)!;
  expect(why.textContent).toMatch(/^Picked automatically because/);
  expect(why.hasAttribute("data-open")).toBe(false);
  expect(why.querySelector("time")).toBeNull();
  await act(async () => taps[0].click());
  expect(taps[0].getAttribute("aria-expanded")).toBe("true");
  expect(why.hasAttribute("data-open")).toBe(true);
});

// 23 Dec 2026: in the Android app, and on the page the app was opened on, Back
// from a call's report draws the lead anew. It stood at the lead's top, with
// that call folded away under See more.
it("comes back from a call's report at that call, also when it was folded away", async () => {
  const report = "33333333-3333-4333-8333-333333333333";
  const call = {
    kind: "call",
    event_id: "44444444-4444-4444-8444-444444444444",
    at: "2026-11-04T09:30:00Z",
    actor_name: "Kavya Fictional",
    connected: true,
    duration_seconds: 154,
    direction: "outgoing",
    submission_id: report,
  } as unknown as LeadEvent;
  const stood: Element[] = [];
  const scroll = vi
    .spyOn(Element.prototype, "scrollIntoView")
    .mockImplementation(function (this: Element) {
      stood.push(this);
    });
  const row = () => host.querySelector(`[data-left-row="${report}"]`);
  const draw = () =>
    act(async () =>
      root.render(<History events={[...events, call]} shown={3} />),
    );
  window.history.replaceState({ __NA: true }, "", "/leads?lead=x");

  // A new visit: the three newest, and nobody is moved.
  await draw();
  expect(row()).toBeNull();
  expect(stood).toEqual([]);

  await act(async () => more()?.click());
  const link = row()?.querySelector("a");
  expect(link?.getAttribute("href")).toContain(report);
  // Opened in another tab: this page wasn't left.
  link?.addEventListener("click", (tap) => tap.preventDefault());
  await act(async () => {
    link?.dispatchEvent(
      new MouseEvent("click", { bubbles: true, metaKey: true }),
    );
  });
  expect(window.history.state).toEqual({ __NA: true });
  await act(async () => link?.click());

  // Back: the lead is drawn anew on the same history entry.
  act(() => root.unmount());
  root = createRoot(host);
  await draw();
  expect(stood).toEqual([row()]);
  // Once: a refresh of the page doesn't pull it there again.
  expect(window.history.state).toEqual({ __NA: true });
  scroll.mockRestore();
  window.history.replaceState(null, "", "/");
});
