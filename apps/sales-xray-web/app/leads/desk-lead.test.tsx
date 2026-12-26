import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { forWhom, longestWord } from "../ui/desk-card/desk-card";
import { DeskKeys } from "../ui/desk-keys";
import { DeskLead, standsAt } from "./desk-lead";
import { ListView } from "./list-view";
import { readLeads, type LeadRow } from "./leads-client";

vi.mock("./leads-client", async (original) => ({
  ...(await original<typeof import("./leads-client")>()),
  readLeads: vi.fn(),
}));

const now = new Date(2026, 11, 26, 11, 0);
const before = (minutes: number) =>
  new Date(now.getTime() - minutes * 60_000).toISOString();
const DAY = 24 * 60;
const row = (more: Partial<LeadRow> = {}): LeadRow => ({
  lead_id: "11111111-1111-4111-8111-111111111111",
  revision: 1,
  name: "Kavita Fictional",
  company: null,
  city: "Baner",
  language: null,
  interest: "8 kW rooftop",
  phone_last4: "0001",
  stage: "new",
  stage_label: "New",
  source: "meta",
  source_label: "Meta form",
  owner_person_id: "p1",
  owner_name: "Rohit Sample",
  why: "New",
  why_kind: "new",
  next_action_at: null,
  created_at: before(2 * DAY + 60),
  attempts: 0,
  calls: 0,
  last_result: null,
  last_result_label: null,
  test_data: false,
  ...more,
});

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("says what happened and what is late, only from the row", () => {
  expect(standsAt(row(), now)).toEqual({
    said: "New from Meta Ads.",
    late: "Nobody called for 2 days.",
  });
  expect(standsAt(row({ created_at: before(12) }), now).late).toBe(
    "Waits for 12 min.",
  );
  // A cold list waits for nobody, and a booked call is not late.
  expect(standsAt(row({ side: "cold" }), now).late).toBeNull();
  expect(
    standsAt(row({ why_kind: "later", next_action_at: before(-DAY) }), now)
      .late,
  ).toBeNull();
  expect(
    standsAt(
      row({
        why_kind: "due",
        calls: 1,
        connected_calls: 1,
        last_result_label: "Interested",
        next_action_at: before(DAY),
      }),
      now,
    ),
  ).toEqual({
    said: "Last call: Interested.",
    late: expect.stringMatching(/^Call was due yesterday 11:00\sam\.$/),
  });
  expect(standsAt(row({ missed_at: before(30) }), now)).toEqual({
    said: "They called 30 min ago.",
    late: "Nobody has called back.",
  });
  expect(
    standsAt(
      row({ why_kind: "closed", stage: "won", stage_label: "Won" }),
      now,
    ),
  ).toEqual({ said: "Won", late: null });
});

it("has one green Call and WhatsApp beside it; without a number it opens the lead", async () => {
  const onTap = vi.fn();
  const onOpen = vi.fn();
  await act(async () =>
    root.render(<DeskLead row={row()} actions={{ onTap }} onOpen={onOpen} />),
  );
  expect(host.querySelector("h2")?.textContent).toBe("Kavita Fictional");
  expect(host.textContent).toContain("8 kW rooftop, Baner");
  expect(host.textContent).toContain("Rohit Sample");
  const [call, whatsapp] = host.querySelectorAll("button");
  expect(call.textContent).toBe("Call Kavita");
  await act(async () => call.click());
  await act(async () => whatsapp.click());
  expect(onTap.mock.calls.map((each) => each[1])).toEqual(["call", "whatsapp"]);
  await act(async () =>
    root.render(
      <DeskLead
        row={row({ phone_last4: null })}
        actions={{ onTap }}
        onOpen={onOpen}
      />,
    ),
  );
  const only = host.querySelectorAll("button");
  expect(only).toHaveLength(1);
  await act(async () => only[0].click());
  expect(onOpen).toHaveBeenCalledWith(row().lead_id);
});

it("puts a name on the button only where it is one", () => {
  expect(forWhom("Call", "Kavita Fictional")).toBe("Call Kavita");
  expect(forWhom("Call", "Dr. Sample Fictional")).toBe("Call Dr. Sample");
  expect(forWhom("Call", "+91 90000 00000")).toBe("Call");
  expect(forWhom("Call", "Unnamed lead")).toBe("Call");
  expect(forWhom("Answer", "~Kavita")).toBe("Answer Kavita");
  expect(forWhom("Call", "Dr. Venkatanarasimharaju")).toBe("Call");
});

it("lets the longest word decide the size of the letters", () => {
  expect(longestWord("Asha Rao")).toBe(4);
  expect(longestWord("Venkataraghavan Rao")).toBe(15);
});

it("tells the page who the list stands at: the first, then where the keys go", async () => {
  const rows = [0, 1, 2].map((n) =>
    row({
      lead_id: `0000000${n}-1111-4111-8111-111111111111`,
      name: `Fictional ${n}`,
    }),
  );
  vi.mocked(readLeads).mockResolvedValue({
    leads: rows,
    total: 3,
    next_offset: null,
  } as Awaited<ReturnType<typeof readLeads>>);
  const stand = vi.fn();
  const opened = vi.fn();
  const draw = (openLead: string | null) =>
    act(async () =>
      root.render(
        <ListView
          canManage={false}
          stage="open"
          stageLabel="All leads"
          scope="mine"
          query=""
          version={0}
          onOpen={opened}
          onStand={openLead ? undefined : stand}
          besideLead={!!openLead}
          openLead={openLead}
        />,
      ),
    );
  await draw(null);
  await act(async () => await new Promise((done) => setTimeout(done, 20)));
  expect(stand.mock.lastCall?.[0]?.name).toBe("Fictional 0");
  const lines = host.querySelectorAll<HTMLElement>("[data-row-key]");
  expect(lines[0].getAttribute("aria-current")).toBe("true");
  lines[1].tabIndex = -1;
  await act(async () => lines[1].focus());
  expect(stand.mock.lastCall?.[0]?.name).toBe("Fictional 1");
  expect(opened).not.toHaveBeenCalled();
  // A lead was open and is closed again: the list stands at that one.
  await draw(rows[2].lead_id);
  await draw(null);
  expect(stand.mock.lastCall?.[0]?.name).toBe("Fictional 2");
});

it("above a table it is one low slab, and leaves the owner to the table", async () => {
  await act(async () =>
    root.render(
      <DeskLead
        wide
        row={row()}
        actions={{ onTap: vi.fn() }}
        onOpen={vi.fn()}
      />,
    ),
  );
  const slab = host.querySelector("section");
  expect(slab?.hasAttribute("data-wide")).toBe(true);
  expect(slab?.textContent).toContain("Kavita Fictional");
  expect(slab?.textContent).toContain("Nobody called");
  expect(slab?.textContent).not.toContain("Rohit Sample");
  expect(slab?.querySelectorAll("button")).toHaveLength(2);
});

it("Esc closes the lead beside the list, and / presses the search above", async () => {
  const close = vi.fn();
  const press = vi.fn();
  const strike = (key: string) =>
    act(async () => {
      host.firstElementChild!.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true }),
      );
    });
  const page = (onClose: (() => void) | null) => (
    <>
      <button id="search" onClick={press}>
        Search
      </button>
      <textarea />
      <DeskKeys onClose={onClose} places={{ search: "#search" }} />
    </>
  );
  await act(async () => root.render(page(close)));
  await strike("Escape");
  expect(close).toHaveBeenCalledTimes(1);
  await strike("/");
  expect(press).toHaveBeenCalledTimes(1);
  // No lead open: Esc is somebody else's.
  await act(async () => root.render(page(null)));
  await strike("Escape");
  expect(close).toHaveBeenCalledTimes(1);
});
