// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { LeadLine, stepLine } from "./desk-view";
import type { LeadRow } from "./leads-client";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// Dipak's Home + Leads handoff (31 Oct 2026, items 74-79), drawn as Leads L1
// (owner, 8 Nov 2026: "Build L1"; docs/design/screens/leads/spec.md §3): in
// the work views a lead is its name; the stage's dot, "Stage · Source"; the
// next step; and Call and WhatsApp.
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const row = {
  lead_id: "11111111-1111-4111-8111-111111111111",
  revision: 1,
  name: "Fictional Neha",
  company: "Fictional Digital",
  city: "Pune",
  language: null,
  interest: "SEO",
  phone_last4: "3210",
  stage: "interested",
  stage_label: "Interested",
  source: "website",
  source_label: "Website",
  owner_person_id: null,
  owner_name: "Fictional Seller",
  why: "Follow-up today",
  why_kind: "due",
  next_action_at: null,
  created_at: "2026-10-30T04:00:00Z",
  attempts: 1,
  calls: 1,
  last_result: null,
  last_result_label: null,
  test_data: true,
  has_email: true,
} as unknown as LeadRow;

const channels = () =>
  [...host.querySelectorAll("button[data-channel]")].map((item) =>
    item.getAttribute("data-channel"),
  );

it("shows the name, stage and source, the next action, Call and WhatsApp", async () => {
  const onTap = vi.fn();
  await act(async () =>
    root.render(
      <ul>
        <LeadLine
          row={row}
          onOpen={() => undefined}
          actions={{ onTap }}
          compact
          stageWord="Open Leads"
        />
      </ul>,
    ),
  );
  expect(host.textContent).toContain("Fictional Neha");
  expect(host.textContent).toContain("Open Leads · Website");
  expect(host.textContent).not.toContain("SEO");
  // WhatsApp beside Call (bug 156); a lead with no number has none.
  expect(channels()).toEqual(["call", "whatsapp"]);
  expect(
    host.querySelectorAll('[aria-label="Open Fictional Neha"]'),
  ).toHaveLength(1);
});

it("leads line 2 with the stage's drawn mark and WhatsApp's own logo", async () => {
  await act(async () =>
    root.render(
      <ul>
        <LeadLine
          row={row}
          onOpen={() => undefined}
          actions={{ onTap: () => undefined }}
          compact
          stageWord="Interested"
          stageTone="var(--lx-warning)"
        />
      </ul>,
    ),
  );
  // The stage's own drawn mark, in its colour, not a dot (owner, 12 Dec 2026).
  const mark = host.querySelector<HTMLElement>("[data-stage-mark]")!;
  expect(mark.style.color).toBe("var(--lx-warning)");
  expect(mark.getAttribute("aria-hidden")).toBe("true");
  expect(host.querySelector('[class*="stageDot"]')).toBeNull();
  // WhatsApp's own logo as it is today (owner, 15 Dec 2026): the green
  // bubble with its white handset.
  const whatsapp = host.querySelector('button[data-channel="whatsapp"]')!;
  expect(whatsapp.querySelector('path[fill="#25D366"]')).not.toBeNull();
  expect(whatsapp.querySelector('[class*="channelMark"]')).toBeNull();
  // A stage the list doesn't know still has its meaning's mark.
  await act(async () =>
    root.render(
      <ul>
        <LeadLine row={row} onOpen={() => undefined} compact />
      </ul>,
    ),
  );
  expect(
    host.querySelector<HTMLElement>("[data-stage-mark]")!.style.color,
  ).not.toBe("");
});

it("says a passed follow-up is late in words: Late · yesterday 7:36 pm", () => {
  const now = new Date("2026-11-08T06:30:00Z");
  const due = { ...row, why: "Call back", why_kind: "due" } as LeadRow;
  const today = stepLine(
    { ...due, next_action_at: "2026-11-08T03:30:00Z" } as LeadRow,
    now,
  );
  expect(today.late).toBe(true);
  // v1.93: short enough for one line at 390 ("was due" went).
  expect(today.text).toMatch(/^today \d/);
  const before = stepLine(
    { ...due, next_action_at: "2026-11-07T03:30:00Z" } as LeadRow,
    now,
  );
  expect(before).toEqual({
    late: true,
    text: expect.stringMatching(/^yesterday \d/),
  });
  // Before yesterday: the day alone, no time, so it stays on one line.
  const older = stepLine(
    { ...due, next_action_at: "2026-10-31T02:03:00Z" } as LeadRow,
    now,
  );
  expect(older.late).toBe(true);
  expect(older.text).toBe(
    new Date("2026-10-31T02:03:00Z").toLocaleDateString("en-IN", {
      day: "numeric",
      month: "short",
    }),
  );
  expect(older.text).not.toMatch(/\d:\d\d/);
  // Still to come, a missed call and a closed lead are never "Late".
  expect(
    stepLine({ ...due, next_action_at: "2026-11-09T03:30:00Z" } as LeadRow, now)
      .late,
  ).toBe(false);
  expect(
    stepLine(
      {
        ...due,
        next_action_at: "2026-11-07T03:30:00Z",
        missed_at: "2026-11-08T06:00:00Z",
      } as LeadRow,
      now,
    ).late,
  ).toBe(false);
  expect(
    stepLine(
      {
        ...due,
        why_kind: "closed",
        next_action_at: "2026-11-07T03:30:00Z",
      } as LeadRow,
      now,
    ),
  ).toEqual({ late: false, text: "" });
});

it("pulses a lead that just arrived, and its name keeps its own box", async () => {
  await act(async () =>
    root.render(
      <ul>
        <LeadLine row={row} onOpen={() => undefined} compact fresh />
      </ul>,
    ),
  );
  const line = host.querySelector("[data-lead-row]")!;
  expect(line.hasAttribute("data-fresh")).toBe(true);
  // The name in its own span (the test robot, 1 Nov 2026), which wraps (L1).
  expect(line.querySelector('[class*="leadNameText"]')?.textContent).toBe(
    "Fictional Neha",
  );
  await act(async () =>
    root.render(
      <ul>
        <LeadLine row={row} onOpen={() => undefined} compact />
      </ul>,
    ),
  );
  expect(
    host.querySelector("[data-lead-row]")!.hasAttribute("data-fresh"),
  ).toBe(false);
});

it("adds the owner for a team's list, and keeps the full card elsewhere", async () => {
  await act(async () =>
    root.render(
      <ul>
        <LeadLine
          row={row}
          onOpen={() => undefined}
          actions={{ onTap: () => undefined }}
          compact
          showOwner
        />
      </ul>,
    ),
  );
  // Part 01 (15 Nov 2026) gave the owner a line of their own; v1.93 (round-2
  // and round-3 judges): the owner's first name is a part of line 2, each part
  // led by its "·" so a wrap never ends a line on it; then the age. v1.96: the
  // source, the owner and the age in one group (leadMeta), one line at any
  // width, so no "·" ever starts a line.
  expect(host.querySelector('[class*="leadSubWords"]')?.textContent).toMatch(
    // The seller's initial ("F") shows when they have no photo (owner, 15
    // Dec 2026: "use the seller's profile icon").
    /^Interested · Website · FFictional · /,
  );
  expect(host.querySelector('[class*="leadMeta"]')?.textContent).toMatch(
    /^· Website · FFictional · /,
  );
  expect(host.querySelector('[class*="leadOwnerWord"]')?.textContent).toBe(
    "· FFictional",
  );
  expect(host.querySelector('[class*="leadSourcePart"]')?.textContent).toBe(
    "· Website",
  );
  // (The old owner line stays in the markup for now, hidden by the CSS.)
  expect(
    host.querySelector('[class*="leadMeta"] > [data-lead-age]')?.textContent,
  ).toMatch(/^· /);
  expect(
    host.querySelector("[data-lead-row]")!.getAttribute("aria-current"),
  ).toBeNull();
  // The lead open beside the list is the current row (option C).
  await act(async () =>
    root.render(
      <ul>
        <LeadLine
          row={row}
          onOpen={() => undefined}
          compact
          showOwner
          current
        />
      </ul>,
    ),
  );
  expect(
    host.querySelector("[data-lead-row]")!.getAttribute("aria-current"),
  ).toBe("true");
  await act(async () =>
    root.render(
      <ul>
        <LeadLine
          row={row}
          onOpen={() => undefined}
          actions={{ onTap: () => undefined }}
        />
      </ul>,
    ),
  );
  expect(channels()).toEqual(["call", "whatsapp", "email"]);
  expect(host.textContent).toContain("SEO · Fictional Digital · Pune");
});

it("turns the next action red only when truly late, and never on a seller's Cold lead", async () => {
  const tone = () =>
    host.querySelector('[class*="leadWhy"]')!.getAttribute("data-tone");
  const show = (lead: LeadRow, quietLate = false) =>
    act(async () =>
      root.render(
        <ul>
          <LeadLine
            row={lead}
            onOpen={() => undefined}
            actions={{ onTap: () => undefined }}
            compact
            quietLate={quietLate}
          />
        </ul>,
      ),
    );
  const late = {
    ...row,
    why: "Call back",
    why_kind: "due",
    next_action_at: "2026-10-30T04:00:00Z",
  } as LeadRow;
  await show(late);
  expect(tone()).toBe("bad");
  // The word says it too, in 500, before the time it was due.
  const why = host.querySelector('[class*="leadWhy"]')!;
  // v1.93: the day alone, no "was due" (one line at 390).
  expect(why.textContent).toMatch(/^Late · (?!was )\S/);
  expect(why.querySelector('[class*="lateWord"]')?.textContent).toBe("Late");
  await show(late, true);
  expect(tone()).toBeNull();
  expect(host.querySelector('[class*="leadWhy"]')!.textContent).toMatch(
    /^Late · /,
  );
  await show({ ...late, next_action_at: "2099-01-01T04:00:00Z" } as LeadRow);
  expect(tone()).toBeNull();
  expect(host.textContent).not.toContain("Late");
});

it("keeps a third line only for a row someone must act on", async () => {
  const show = (lead: LeadRow) =>
    act(async () =>
      root.render(
        <ul>
          <LeadLine
            row={lead}
            onOpen={() => undefined}
            actions={{ onTap: () => undefined }}
            compact
          />
        </ul>,
      ),
    );
  const third = () => host.querySelector('[class*="leadWhy"]')?.textContent;
  // A call booked for another day: two lines (bug 156; the L1 judge).
  await show({
    ...row,
    why: "Next call",
    why_kind: "later",
    next_action_at: "2099-01-01T04:00:00Z",
  } as LeadRow);
  expect(third()).toBeUndefined();
  // Due later today: the third line says when.
  const later = new Date(Date.now() + 60_000);
  if (later.toDateString() === new Date().toDateString()) {
    await show({
      ...row,
      why: "Next call",
      why_kind: "later",
      next_action_at: later.toISOString(),
    } as LeadRow);
    expect(third()).toMatch(/^Next call · today /);
  }
  // Nobody owns it yet: the third line says so.
  await show({
    ...row,
    why: "Waiting for an owner",
    why_kind: "waiting",
  } as LeadRow);
  expect(third()).toContain("Waiting for an owner");
  // A lead added days ago that nobody waits on: two lines, no "Added …".
  await show({ ...row, why: "New lead", why_kind: "new" } as LeadRow);
  expect(third()).toBeUndefined();
  expect(host.textContent).not.toMatch(/Added .+ ago/);
  // An older enquiry's day ends the middle line instead, said once.
  await show({
    ...row,
    why: "New lead",
    why_kind: "new",
    source: "meta",
    side: "cold",
    received_at: "2026-10-03T04:00:00Z",
  } as LeadRow);
  expect(third()).toBeUndefined();
  expect(host.querySelector('[class*="leadSub"]')!.textContent).toMatch(
    / · Older enquiry · /,
  );
  expect(host.textContent!.match(/Older enquiry/g)).toHaveLength(1);
  // Won or lost: no next step.
  await show({ ...row, why: "Won", why_kind: "closed" } as LeadRow);
  expect(third()).toBeUndefined();
});

it("puts a new Inbound enquiry's wait on its last line, quiet", async () => {
  const show = (lead: LeadRow) =>
    act(async () =>
      root.render(
        <ul>
          <LeadLine
            row={lead}
            onOpen={() => undefined}
            actions={{ onTap: () => undefined }}
            compact
            stageWord="New Lead"
          />
        </ul>,
      ),
    );
  const fresh = {
    ...row,
    why: "New lead",
    why_kind: "new",
    side: "inbound",
    attempts: 0,
    last_contact_at: null,
    created_at: new Date(Date.now() - 12 * 60_000).toISOString(),
  } as LeadRow;
  const why = () => host.querySelector('[class*="leadWhy"]')!;
  await show(fresh);
  expect(host.querySelector('[class*="leadSubWords"]')!.textContent).toBe(
    "New Lead · Website · 12 min",
  );
  expect(why().textContent).toBe("Waiting 12 min");
  // A wait is quiet, however long: red only for Late (part 01; L1).
  expect(why().getAttribute("data-tone")).toBeNull();
  await show({
    ...fresh,
    created_at: new Date(Date.now() - 20 * 60_000).toISOString(),
  } as LeadRow);
  expect(why().getAttribute("data-tone")).toBeNull();
  await show({ ...fresh, side: "cold" } as LeadRow);
  expect(host.textContent).not.toContain("Waiting");
  // No number: no WhatsApp.
  await show({ ...fresh, phone_last4: null } as LeadRow);
  expect(channels()).toEqual(["call"]);
});

it("gives an owner a tick that starts picking, and a seller none", async () => {
  const onPick = vi.fn();
  await act(async () =>
    root.render(
      <ul>
        <LeadLine
          row={row}
          onOpen={() => undefined}
          actions={{ onTap: () => undefined }}
          compact
          onPick={onPick}
        />
      </ul>,
    ),
  );
  const tick = host.querySelector<HTMLButtonElement>(
    '[aria-label="Select Fictional Neha"]',
  )!;
  await act(async () => tick.click());
  expect(onPick).toHaveBeenCalledWith(row);
  await act(async () =>
    root.render(
      <ul>
        <LeadLine
          row={row}
          onOpen={() => undefined}
          actions={{ onTap: () => undefined }}
          compact
        />
      </ul>,
    ),
  );
  expect(host.querySelector('[aria-label="Select Fictional Neha"]')).toBeNull();
});

// Owner, live bench, 12 Dec 2026: the face picks the lead as a long press
// does; the source, the time, the owner and the next step open a quick look,
// and none of them opens the lead.
it("picks the lead from its face and opens a quick look from its parts", async () => {
  const onHold = vi.fn();
  const onOpen = vi.fn();
  await act(async () =>
    root.render(
      <ul>
        <LeadLine
          row={row}
          onOpen={onOpen}
          actions={{ onTap: () => undefined, onHold }}
          compact
        />
      </ul>,
    ),
  );
  await act(async () =>
    host.querySelector<HTMLElement>("[data-face-menu]")!.click(),
  );
  expect(onHold).toHaveBeenCalledWith(row);
  await act(async () =>
    host.querySelector<HTMLElement>('[data-peek="source"]')!.click(),
  );
  expect(onOpen).not.toHaveBeenCalled();
  expect(document.querySelector("dialog")?.textContent).toContain("came from");
});

// Owner, live bench, 12 Dec 2026: Select keeps the card; its face is the
// tick, a tap ticks it, and it never opens the lead.
it("keeps the card in Select, its face the tick", async () => {
  const onToggle = vi.fn();
  const onOpen = vi.fn();
  const draw = (picked: boolean) =>
    act(async () =>
      root.render(
        <ul>
          <LeadLine
            row={row}
            onOpen={onOpen}
            actions={{ onTap: () => undefined }}
            compact
            picking={{ picked }}
            onToggle={onToggle}
          />
        </ul>,
      ),
    );
  await draw(false);
  const card = host.querySelector<HTMLElement>('[role="checkbox"]')!;
  expect(card.getAttribute("aria-checked")).toBe("false");
  await act(async () => card.click());
  expect(onToggle).toHaveBeenCalledWith(row);
  expect(onOpen).not.toHaveBeenCalled();
  await draw(true);
  expect(
    host.querySelector('[role="checkbox"]')!.getAttribute("aria-checked"),
  ).toBe("true");
  expect(host.querySelector("[data-picked]")).not.toBeNull();
});

// Owner, live bench, 12 Dec 2026: by the seller's name, their own photo when
// they set one; no stand-in icon when they haven't.
it("puts the seller's own photo by their name, and their initial without one", async () => {
  const draw = (photo: string | null) =>
    act(async () =>
      root.render(
        <ul>
          <LeadLine
            row={{ ...row, owner_photo_url: photo } as LeadRow}
            onOpen={() => undefined}
            actions={{ onTap: () => undefined }}
            compact
            showOwner
          />
        </ul>,
      ),
    );
  await draw(null);
  const bare = host.querySelector('[class*="leadOwnerWord"]')!;
  expect(bare.querySelector("img")).toBeNull();
  expect(bare.textContent).toBe("· FFictional");

  await draw("data:image/gif;base64,R0lGODlhAQABAAAAACw=");
  const face = host.querySelector('[class*="leadOwnerWord"]')!;
  expect(face.querySelector("img")?.getAttribute("src")).toBe(
    "data:image/gif;base64,R0lGODlhAQABAAAAACw=",
  );
  expect(face.textContent).toBe("· Fictional");
});

// A file's own list name can be longer than the row has room for: it gives way
// to the time and the owner on a phone (leads.module.css, data-long).
it("marks a long source, so the time and the owner keep their place", async () => {
  const meta = () => host.querySelector('[class*="leadMeta"]');
  const draw = (source_label: string) =>
    act(async () =>
      root.render(
        <ul>
          <LeadLine
            row={{ ...row, source: "csv", source_label }}
            onOpen={() => {}}
            showOwner
            compact
          />
        </ul>,
      ),
    );
  await draw("Expo list");
  expect(meta()?.hasAttribute("data-long")).toBe(false);
  await draw("Fictional expo list, day two");
  expect(meta()?.hasAttribute("data-long")).toBe(true);
  // The whole name is there to read, with the time and the owner after it.
  expect(meta()?.textContent).toContain("Fictional expo list, day two");
  expect(meta()?.querySelector("[data-lead-age]")).not.toBeNull();
  expect(meta()?.textContent).toContain("Fictional");
});
