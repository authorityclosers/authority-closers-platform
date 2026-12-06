import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({
  done: vi.fn(),
  closed: vi.fn(),
  calendar: vi.fn(),
}));
vi.mock("./pipeline-client", async (original) => ({
  ...(await original<typeof import("./pipeline-client")>()),
  meetingDone: api.done,
  meetingNotHeld: api.closed,
  meetingCalendar: api.calendar,
}));
vi.mock("../../notice-center", () => ({ notify: vi.fn() }));
import { MeetingCard } from "./meeting-card";
import type { LeadDetail } from "../leads-client";
import { resetBackCloseForTests } from "../../ui/back-close";
(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
const detail = {
  lead: { lead_id: "fictional-lead", revision: 2, name: "Priya Fictional" },
  phone: "+919876543210",
  can_edit: true,
  meeting: {
    meeting_id: "fictional-visit",
    revision: 1,
    status: "scheduled",
    starts_at: "2026-12-08T09:30:00Z",
    duration_minutes: 30,
    mode: "in_person",
    mode_label: "In person",
    location: "Fictional office",
    link: null,
    agenda: null,
  },
  moves: [
    {
      step: "interested",
      label: "Interested",
      group: "active",
      kind: "interested",
      needs: ["next_action"],
      milestone: "qualified",
      asks: [],
      reasons: [],
    },
  ],
} as unknown as LeadDetail;
let root: Root;
let host: HTMLDivElement;
const button = (text: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent?.trim() === text,
  )!;
beforeEach(() => {
  resetBackCloseForTests();
  vi.clearAllMocks();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  resetBackCloseForTests();
});
it("requires a cancellation reason and sends the selected reason with the stage", async () => {
  api.closed.mockResolvedValue({ ...detail, meeting: null });
  await act(async () =>
    root.render(<MeetingCard detail={detail} onChanged={() => {}} />),
  );
  await act(async () => button("Didn't happen").click());
  await act(async () => button("Cancelled").click());
  await act(async () => button("Interested").click());
  await act(async () => button("Tomorrow morning").click());
  expect(button("Save next step").disabled).toBe(true);
  await act(async () => button("Buyer unavailable").click());
  expect(button("Save next step").disabled).toBe(false);
  await act(async () => button("Save next step").click());
  expect(api.closed).toHaveBeenCalledWith(
    detail.lead,
    "fictional-visit",
    expect.objectContaining({
      status: "cancelled",
      cancel_reason: "buyer_unavailable",
      step: "interested",
    }),
  );
});
it("requires outcome and next step before completion, and keeps sharing manual", async () => {
  api.done.mockResolvedValue({ ...detail, meeting: null });
  await act(async () =>
    root.render(<MeetingCard detail={detail} onChanged={() => {}} />),
  );
  await act(async () => button("It happened").click());
  expect(button("Save visit outcome").disabled).toBe(true);
  await act(async () => button("Needs time").click());
  await act(async () => button("Tomorrow morning").click());
  await act(async () =>
    [...document.querySelectorAll<HTMLButtonElement>("fieldset button")]
      .filter((b) => b.textContent === "Interested")
      .at(-1)!
      .click(),
  );
  await act(async () => button("Save visit outcome").click());
  expect(api.done).toHaveBeenCalledWith(
    detail.lead,
    "fictional-visit",
    expect.objectContaining({ outcome: "needs_time", step: "interested" }),
  );
});
it("loads private calendar links only on demand and provides a buyer draft", async () => {
  api.calendar.mockResolvedValue({
    ics: "BEGIN:VCALENDAR\r\nEND:VCALENDAR",
    google_url: "https://calendar.google.com/calendar/render?action=TEMPLATE",
  });
  await act(async () =>
    root.render(<MeetingCard detail={detail} onChanged={() => {}} />),
  );
  expect(api.calendar).not.toHaveBeenCalled();
  await act(async () => button("Calendar and sharing").click());
  expect(
    document.querySelector('a[href^="https://wa.me/"]')?.textContent,
  ).toContain("Share visit details");
  await act(async () => button("Get calendar links").click());
  expect(document.querySelector('a[download="visit.ics"]')).not.toBeNull();
  expect(
    document.querySelector('a[href^="https://calendar.google.com/"]'),
  ).not.toBeNull();
});

it("ignores a late completion response after switching to another lead", async () => {
  let resolve!: (next: LeadDetail) => void;
  api.done.mockImplementation(
    () =>
      new Promise<LeadDetail>((done) => {
        resolve = done;
      }),
  );
  const changed = vi.fn();
  await act(async () =>
    root.render(<MeetingCard detail={detail} onChanged={changed} />),
  );
  await act(async () => button("It happened").click());
  await act(async () => button("Needs time").click());
  await act(async () => button("Tomorrow morning").click());
  await act(async () => button("Save visit outcome").click());
  await act(async () =>
    root.render(
      <MeetingCard
        detail={{
          ...detail,
          lead: { ...detail.lead, lead_id: "fictional-other" },
        }}
        onChanged={changed}
      />,
    ),
  );
  await act(async () => resolve({ ...detail, meeting: null }));
  expect(changed).not.toHaveBeenCalled();
});
