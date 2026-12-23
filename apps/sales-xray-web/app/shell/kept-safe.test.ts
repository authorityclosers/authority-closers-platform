import { expect, it } from "vitest";

import { forDevice } from "./kept-safe";

it("leaves whole phone numbers, recordings' addresses and ready messages behind", () => {
  expect(
    forDevice({
      next_lead: {
        name: "Asha Rao",
        phone: "+910000012345",
        phone_last4: "2345",
        phone_numbers: ["+910000012345"],
      },
      call: { topic: "Site visit", audio_url: "https://example.test/a.m4a" },
      templates: [{ key: "hello", text: "Call me on 00000 12345" }],
    }),
  ).toEqual({
    next_lead: { name: "Asha Rao", phone_last4: "2345" },
    call: { topic: "Site visit" },
  });
});

it("keeps the last four digits of a number typed as a name or in a note", () => {
  expect(
    forDevice({
      name: "+91 00000 12345",
      title: "Call 00000-12345 about the flat",
      topic: "Call_00000012345_in",
      list: ["0000012345", "Pune"],
      dated: "2026-12-23 call 00000 12345",
    }),
  ).toEqual({
    name: "••••2345",
    title: "Call ••••2345 about the flat",
    topic: "Call_••••2345_in",
    list: ["••••2345", "Pune"],
    dated: "2026-12-23 call ••••2345",
  });
});

it.each([
  ["Meera-0000012345", "Meera-••••2345"],
  ["0000012345-Meera", "••••2345-Meera"],
  ["Meera0000012345", "Meera••••2345"],
  ["WA0000012345", "WA••••2345"],
  ["Visit Meera-0000012345-00.m4a", "Visit Meera-••••4500.m4a"],
  ["मीरा ००००० १२३४५", "मीरा ••••२३४५"],
  [
    "Meet at https://meet.example.test/j/visit?pwd=Fictional1, 4 pm",
    "Meet at https://meet.example.test/j/visit 4 pm",
  ],
  ["meet.example.test/visit?pwd=Fictional1", "meet.example.test/visit"],
])("hides what is written against a name or in a link: %s", (typed, kept) => {
  expect(forDevice({ name: typed })).toEqual({ name: kept });
});

it("keeps an id, a day and a question as they are inside a text", () => {
  const answer = {
    photo: "/v1/people/a1234567-1234-4123-8123-123456789012/photo?v=1a2b3c4d",
    days: ["2026-12-23", "week of 2026-12-21"],
    note: "Flat 1203, 411001. Ready to move in? Yes/no?",
  };
  expect(forDevice(answer)).toEqual(answer);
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
    from: "2026-12-23T04:45:00Z",
    amount: 1234567890123,
    note: "Flat 1203, 2 BHK, 85 lakh, budget 2026-27",
    nothing: null,
    ready: true,
  };
  expect(forDevice(answer)).toEqual(answer);
});
