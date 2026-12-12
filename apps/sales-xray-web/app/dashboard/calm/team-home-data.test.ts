import { expect, it, vi } from "vitest";

import { deskRequest, type LeadRow } from "../../leads/leads-client";
import { arrival, readFirstCalls, waitingMinutes } from "./team-home-data";

vi.mock("../../leads/leads-client", () => ({
  deskRequest: vi.fn(),
}));

it("reads the team's inbound work and keeps first calls apart from follow-ups and tests", async () => {
  const first = { lead_id: "first", attempts: 0, calls: 0, test_data: false };
  const followUp = {
    lead_id: "follow-up",
    attempts: 1,
    calls: 1,
    test_data: false,
    next_action_at: "2026-12-11T07:12:00Z",
  };
  const sample = { ...first, lead_id: "sample", test_data: true };
  vi.mocked(deskRequest)
    .mockResolvedValueOnce({
      leads: [first, followUp, sample],
      total: 2,
      next_offset: null,
    })
    .mockResolvedValueOnce({
      leads: [first, sample],
      total: 2,
      next_offset: null,
    });
  const signal = new AbortController().signal;
  const queue = await readFirstCalls("first_enquiry", signal);
  expect(queue).toEqual({
    rows: [first],
    toCall: 2,
    more: false,
    followUps: [{ lead: followUp, at: followUp.next_action_at }],
  });
  expect(deskRequest).toHaveBeenCalledWith(
    "/leads?scope=team&side=inbound&view=to_call&fresh=1&step=first_enquiry&sort=created&order=asc",
    { signal },
  );
  // GET /v1/lead-desk/leads refuses unknown query keys (422); it has no limit.
  for (const [path] of vi.mocked(deskRequest).mock.calls)
    expect(String(path)).not.toMatch(/[?&]limit=/);
});

it("measures the wait from the enquiry rather than the import", () => {
  const lead = {
    created_at: "2026-12-11T07:40:00Z",
    received_at: "2026-12-11T06:02:00Z",
  } as LeadRow;
  expect(arrival(lead)).toBe(lead.received_at);
  expect(waitingMinutes(lead, Date.parse("2026-12-11T07:42:00Z"))).toBe(100);
});
