import { expect, it } from "vitest";

import type { LeadEvent } from "./leads-client";
import { eventText, formAnswer } from "./lead-sheet";

const changed = (event: Partial<LeadEvent>): LeadEvent =>
  ({
    kind: "edited",
    at: "2026-11-14T10:00:00Z",
    actor_name: null,
    changed: ["city"],
    ...event,
  }) as LeadEvent;

// Tester report 211 (production 1.58, 14 Nov 2026): a change no person made
// read "The desk changed city", and nobody could tell who the desk was.
it("names who changed a lead in words a seller knows", () => {
  expect(eventText(changed({ actor_name: "Priya Fictional" })).title).toMatch(
    /^Priya Fictional changed city/,
  );
  // The lead rules, a website form, an import or a connected app.
  expect(eventText(changed({})).title).toMatch(/^Sales XRay changed city/);
  // A person whose name the app can't read.
  expect(
    eventText(
      changed({ actor_person_id: "0b6e7c52-3f0e-4a8e-9a55-2d4f1c9e8b10" }),
    ).title,
  ).toMatch(/^A teammate changed city/);
  expect(eventText(changed({})).title).not.toMatch(/desk/i);
});

// Live app, 18 Dec 2026: a lead's history read "Sales XRay changed next_step",
// and its form answers "sales_head_/_sales_manager".
it("writes a changed field and a picked form answer as words", () => {
  expect(eventText(changed({ changed: ["next_step"] })).title).toBe(
    "Sales XRay changed next step",
  );
  expect(formAnswer("sales_head_/_sales_manager")).toBe(
    "Sales head / sales manager",
  );
  expect(formAnswer("sales_team_discipline_and_management")).toBe(
    "Sales team discipline and management",
  );
  for (const typed of [
    "2–5",
    "yes",
    "asha_k@example.test",
    "my_shop and more",
    "AC_Dec_Leads",
    "https://example.test/a_b",
  ])
    expect(formAnswer(typed)).toBe(typed);
});

// Live app, 18 Dec 2026: "Sales XRay sent a WhatsApp" over "Failed".
it("never says a message that failed was sent", () => {
  const message = (status: string) =>
    eventText(
      changed({
        kind: "message",
        channel: "WhatsApp",
        touch: { channel: "whatsapp", status } as LeadEvent["touch"],
      } as Partial<LeadEvent>),
    ).title;
  expect(message("failed")).toBe("Sales XRay tried to send a WhatsApp");
  expect(message("expired")).toBe("Sales XRay tried to send a WhatsApp");
  expect(message("delivered")).toBe("Sales XRay sent a WhatsApp");
});

it("says a lead was added by hand, and where every other one came in from", () => {
  const came = (source_label: string | null) =>
    eventText(changed({ kind: "captured", source_label, changed: [] })).title;
  expect(came("Added by hand")).toBe("Added by hand");
  expect(came("Website form")).toBe("Came in from Website form");
  expect(came(null)).toBe("Came in from a source");
});

// Seen on the lead's page, 24 Dec 2026: "next yesterday 2:09 pm".
it("says a follow-up that has gone by was, and one to come is next", () => {
  const result = (hours: number) =>
    eventText(
      changed({
        kind: "result",
        actor_name: "Priya Fictional",
        connected: true,
        stage_label: "Interested",
        next_action_at: new Date(Date.now() + hours * 3_600_000).toISOString(),
      }),
    ).title;
  expect(result(-24)).toMatch(/Interested · follow-up was yesterday /);
  expect(result(24)).toMatch(/Interested · next tomorrow /);
});
