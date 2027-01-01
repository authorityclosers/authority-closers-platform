import { expect, it } from "vitest";

import { eventText } from "../event-text";
import type { LeadEvent } from "../leads-client";

const said = (did: string, amount: number | null, day: string | null = null) =>
  eventText({
    kind: "edited",
    actor_name: "Asha Fictional",
    changed: null,
    money: { did, amount, day },
  } as unknown as LeadEvent);

it("says on a lead what happened to its money", () => {
  expect(said("added", 85_000, "2026-12-29")).toEqual({
    title: "Asha Fictional put in ₹85,000 to pay",
    detail: "By 29 Dec",
  });
  expect(said("paid", 20_000).title).toBe("Asha Fictional marked ₹20,000 paid");
  expect(said("promised", null, "2026-12-29")).toEqual({
    title: "They promised to pay on 29 Dec",
    detail: "Asha Fictional wrote it down",
  });
  expect(said("reminded", 20_000)).toEqual({
    title: "Asha Fictional reminded them of ₹20,000",
    detail: "From their own WhatsApp",
  });
  expect(said("promised", null).title).toContain("took the promised day off");
});

it("says what was answered about two payments of one amount", () => {
  expect(said("same", 4_000).title).toBe(
    "Asha Fictional said ₹4,000 came once, not twice",
  );
  expect(said("another", 4_000).title).toBe(
    "Asha Fictional said ₹4,000 came twice",
  );
});
