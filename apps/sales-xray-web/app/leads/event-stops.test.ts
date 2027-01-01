import { expect, it } from "vitest";

import { eventText } from "./event-text";
import type { LeadEvent } from "./leads-client";

// 28 Dec 2026: after a STOP and a START the history read "Sales XRay changed".
const line = (
  stop: Partial<NonNullable<LeadEvent["stop"]>>,
  event: Partial<LeadEvent> = {},
) =>
  eventText({
    kind: "edited",
    at: "2026-12-28T10:00:00Z",
    actor_name: null,
    stop: {
      did: "stopped",
      channel: "WhatsApp",
      said_on: null,
      noted: false,
      how: null,
      auto_only: false,
      ...stop,
    },
    ...event,
  } as LeadEvent);

it("says that they asked us to stop, and where", () => {
  expect(line({}).title).toBe("They asked us to stop messages on WhatsApp");
  expect(line({ channel: null }).title).toBe("They asked us to stop messages");
  expect(line({ auto_only: true }).detail).toBe(
    "Automatic messages stopped. A person can still write.",
  );
  expect(line({ said_on: "Instagram" })).toEqual({
    title: "Messages on WhatsApp stopped too",
    detail: "They asked us to stop on Instagram",
  });
  expect(line({ did: "stopped_offers" }).title).toBe(
    "They stopped our offers on WhatsApp",
  );
});

it("says that they came back", () => {
  expect(line({ did: "yes_again" }).title).toBe(
    "They came back: messages on WhatsApp are fine again",
  );
});

it("names the teammate who tapped or wrote it down", () => {
  const by = { actor_name: "Asha Fictional" };
  expect(
    line(
      { did: "not_a_stop", channel: "Messenger" },
      { ...by, kind: "suggestion", note: "Asha Fictional read it" },
    ),
  ).toEqual({
    title: "Asha Fictional tapped “Not a stop” on Messenger",
    detail: "Automatic messages may go again",
  });
  expect(line({ noted: true, how: "Said on a call" }, by)).toEqual({
    title: "Asha Fictional noted that they want no messages on WhatsApp",
    detail: "Said on a call",
  });
  expect(
    line({ did: "yes_again", noted: true, channel: "Email" }, by).title,
  ).toBe("Asha Fictional noted that they agree to emails");
});

it("leaves every other line, and one it doesn't know, as it was", () => {
  const other = { kind: "edited", actor_name: null, changed: ["city"] };
  expect(eventText(other as LeadEvent).title).toMatch(/changed city/);
  expect(
    line({ did: "later" }, { kind: "suggestion", note: "Their words" }).title,
  ).toBe("Their words");
});
