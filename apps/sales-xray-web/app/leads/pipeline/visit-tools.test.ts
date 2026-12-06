import { describe, expect, it } from "vitest";
import { buyerVisitText, buyerWhatsApp, visitUrgency } from "./visit-tools";
import type { MeetingView } from "./pipeline-client";

const meeting: MeetingView = {
  meeting_id: "fictional-visit",
  revision: 2,
  status: "scheduled",
  starts_at: "2026-12-08T09:30:00Z",
  duration_minutes: 30,
  mode: "in_person",
  mode_label: "In person",
  link: null,
  location: "Fictional office & showroom, Pune",
  agenda: null,
  outcome_note: null,
  host_person_id: null,
  host_name: null,
};
describe("visit tools", () => {
  it("marks overdue, starting soon and upcoming visits without hiding late ones", () => {
    const start = Date.parse(meeting.starts_at);
    expect(visitUrgency(meeting.starts_at, start + 1).tone).toBe("late");
    expect(visitUrgency(meeting.starts_at, start - 20 * 60_000).tone).toBe(
      "soon",
    );
    expect(visitUrgency(meeting.starts_at, start - 2 * 3_600_000).tone).toBe(
      "today",
    );
    expect(visitUrgency(meeting.starts_at, start - 48 * 3_600_000).tone).toBe(
      "later",
    );
  });
  it("creates an encoded buyer draft with time, place and directions", () => {
    const text = buyerVisitText(meeting, "Priya Fictional");
    const href = buyerWhatsApp("+91 98765 43210", text)!;
    const url = new URL(href);
    expect(url.pathname).toBe("/919876543210");
    expect(url.searchParams.get("text")).toBe(text);
    expect(text).toContain("Fictional office & showroom, Pune");
    expect(text).toContain(
      "https://www.google.com/maps/search/?api=1&query=Fictional+office",
    );
    expect(text).toContain("8");
  });
  it("offers no link without a full number and makes cancellation explicit", () => {
    expect(buyerWhatsApp(null, "draft")).toBeNull();
    expect(buyerWhatsApp("1234", "draft")).toBeNull();
    const text = buyerVisitText(meeting, "Priya Fictional", true);
    expect(text).toContain("cancelled");
    expect(text).not.toContain("maps/search");
  });
});
