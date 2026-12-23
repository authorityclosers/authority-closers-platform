import { expect, it } from "vitest";

import { forDevice } from "./kept-safe";

it("leaves whole phone numbers, recordings' addresses and ready messages behind", () => {
  expect(
    forDevice({
      next_lead: {
        name: "Asha Rao",
        phone: "+919800012345",
        phone_last4: "2345",
        phone_numbers: ["+919800012345"],
      },
      call: { topic: "Site visit", audio_url: "https://example.test/a.m4a" },
      templates: [{ key: "hello", text: "Call me on 98000 12345" }],
    }),
  ).toEqual({
    next_lead: { name: "Asha Rao", phone_last4: "2345" },
    call: { topic: "Site visit" },
  });
});

it("keeps the last four digits of a number typed as a name or in a note", () => {
  expect(
    forDevice({
      name: "+91 98000 12345",
      title: "Call 98000-12345 about the flat",
      topic: "Call_09800012345_in",
      list: ["9800012345", "Pune"],
    }),
  ).toEqual({
    name: "••••2345",
    title: "Call ••••2345 about the flat",
    topic: "Call_••••2345_in",
    list: ["••••2345", "Pune"],
  });
});

it("never touches ids, keys, times, links, amounts or shorter numbers", () => {
  const answer = {
    lead_id: "00000000-0000-4000-8000-000000000012",
    seen: ["11111111-1111-4111-8111-111111111111"],
    source_key: "form_123456789012345",
    photo_url: "https://example.test/1234567890123.jpg",
    start: "2026-12-23T10:15:00.123456+05:30",
    day: "2026-12-23",
    due_at: "2026-12-23 10:15:00",
    amount: 1234567890123,
    note: "Flat 1203, 2 BHK, 85 lakh, budget 2026-27",
    nothing: null,
    ready: true,
  };
  expect(forDevice(answer)).toEqual(answer);
});
