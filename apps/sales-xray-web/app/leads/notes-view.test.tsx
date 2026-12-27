// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ read: vi.fn(), notify: vi.fn() }));

const access = vi.hoisted(() => ({
  authenticated: true,
  confirmed: true,
  context: { personId: "p", tenantId: "t", sessionId: "s" },
}));
vi.mock("../workspace-access", async (original) => ({
  ...(await original<typeof import("../workspace-access")>()),
  useWorkspaceAccess: () => access,
}));
vi.mock("../notice-center", () => ({ notify: calls.notify }));
vi.mock("./leads-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./leads-client")>()),
  readNotes: calls.read,
}));

import type { ActivityPage, LeadEvent } from "./leads-client";
import { NotesView, notesQuery } from "./notes-view";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = new Date("2026-10-24T12:00:00Z");

const PAGE: ActivityPage = {
  items: [
    {
      event_id: "e2",
      lead_id: "lead-2",
      lead_name: "ravi sample",
      stage_label: "Call back",
      event: {
        kind: "result",
        at: "2026-10-24T11:00:00Z",
        actor_name: "meera fictional",
        actor_person_id: "p1",
        note: "Try after 6 pm",
      } as LeadEvent,
    },
    {
      event_id: "e1",
      lead_id: "lead-1",
      lead_name: "asha fictional",
      stage_label: "Interested",
      event: {
        kind: "note",
        at: "2026-10-24T09:00:00Z",
        actor_name: "meera fictional",
        note: "Wants the brochure on WhatsApp",
      } as LeadEvent,
    },
  ],
  next_before: null,
  counts: { note: 2 },
};

let container: HTMLDivElement;
let root: Root;
const opened: [string, string][] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  opened.length = 0;
  calls.read.mockResolvedValue(PAGE);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.clearAllMocks();
  window.history.replaceState(null, "");
});

async function show() {
  await act(async () => {
    root.render(
      <NotesView
        onOpen={(leadId, at) => opened.push([leadId, at])}
        now={() => NOW}
      />,
    );
  });
}

it("lists what was written, newest first, with who wrote it, and opens the lead there", async () => {
  await show();
  expect(calls.read).toHaveBeenCalledWith(null, null, expect.anything());
  const rows = [...container.querySelectorAll("[data-lead-row]")];
  expect(rows.map((row) => row.querySelector("strong")?.textContent)).toEqual([
    "Ravi Sample",
    "Asha Fictional",
  ]);
  expect(rows[0].textContent).toContain("Try after 6 pm");
  expect(rows[0].textContent).toContain("Meera F. · Call back");
  expect(
    rows[0].querySelector('img[src="/v1/people/p1/photo"]'),
  ).not.toBeNull();
  // The lead's face leads the row; the seller's stands before their name.
  expect(rows[0].textContent).toMatch(/^RSRavi Sample/);
  await act(async () => (rows[1] as HTMLButtonElement).click());
  expect(opened).toEqual([["lead-1", "2026-10-24T09:00:00Z"]]);
});

it("finds notes by a few words after a short pause, and says when none say them", async () => {
  await show();
  calls.read.mockResolvedValue({ items: [], next_before: null, counts: {} });
  const box = container.querySelector<HTMLInputElement>("input[type=search]");
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    set?.call(box, "brochure");
    box?.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(calls.read).toHaveBeenCalledTimes(1);
  await act(async () => {
    vi.advanceTimersByTime(300);
  });
  expect(calls.read).toHaveBeenLastCalledWith(
    "brochure",
    null,
    expect.anything(),
  );
  expect(container.textContent).toContain("No notes say that");
});

it("comes back from a lead to the same search and the same note", async () => {
  const seen: (string | undefined)[] = [];
  const shown = vi
    .spyOn(HTMLElement.prototype, "scrollIntoView")
    .mockImplementation(function (this: HTMLElement) {
      seen.push(this.dataset.leftRow);
    });
  await show();
  const box = () =>
    container.querySelector<HTMLInputElement>("input[type=search]")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set?.call(box(), "brochure");
    box().dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    vi.advanceTimersByTime(300);
  });
  await act(async () =>
    container.querySelectorAll<HTMLButtonElement>("[data-lead-row]")[1].click(),
  );
  act(() => root.unmount());
  root = createRoot(container);
  calls.read.mockClear();
  await show();
  expect(box().value).toBe("brochure");
  expect(calls.read).toHaveBeenLastCalledWith(
    "brochure",
    null,
    expect.anything(),
  );
  expect(seen).toEqual(["e1"]);
  // A new visit starts at the top, with nothing looked for.
  act(() => root.unmount());
  root = createRoot(container);
  window.history.replaceState(null, "");
  await show();
  expect(box().value).toBe("");
  expect(seen).toEqual(["e1"]);
  shown.mockRestore();
});

it("looks for two letters at least", () => {
  expect(notesQuery(" a ")).toBe("");
  expect(notesQuery(" 6 pm ")).toBe("6 pm");
});

it("puts older notes under the page they follow, never under a newer one", async () => {
  const words = (...ids: string[]) =>
    ids.map((id) => ({
      ...PAGE.items[1],
      event_id: id,
      event: { ...PAGE.items[1].event, note: `Note ${id}` },
    }));
  const page = (next: string | null, ...ids: string[]) => ({
    items: words(...ids),
    next_before: next,
    counts: {},
  });
  // What stood here last time.
  calls.read.mockResolvedValue(page("c", "n3", "n2"));
  await show();
  act(() => root.unmount());
  root = createRoot(container);
  let newest: (value: ActivityPage) => void = () => undefined;
  let older: (value: ActivityPage) => void = () => undefined;
  calls.read.mockImplementation(
    (_q, before) =>
      new Promise((next) => {
        if (before) older = next;
        else newest = next;
      }),
  );
  await show();
  const tap = () =>
    act(async () =>
      [...container.querySelectorAll("button")]
        .find((item) => item.textContent === "Show older")!
        .click(),
    );
  await tap();
  // One was written since, so the newest page ends one earlier.
  await act(async () => newest(page("d", "n4", "n3")));
  await act(async () => older(page(null, "n1")));
  expect(container.textContent).not.toContain("Note n1");
  await tap();
  expect(calls.read).toHaveBeenLastCalledWith(null, "d");
  await act(async () => older(page(null, "n2", "n1")));
  expect(container.textContent?.match(/Note n\d/g)).toEqual([
    "Note n4",
    "Note n3",
    "Note n2",
    "Note n1",
  ]);
});
