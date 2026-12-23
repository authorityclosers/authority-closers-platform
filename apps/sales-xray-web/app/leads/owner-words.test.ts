import { describe, expect, it } from "vitest";

import { firstContactWords, inOneLine, ownerNote } from "./owner-words";

describe("who a lead is with, in plain words", () => {
  it("rewords the lead rules' notes", () => {
    expect(ownerNote("0 open leads (fewest)")).toBe(
      "Picked automatically because they had the fewest open leads.",
    );
    // The viewer's own lead, and one they moved themselves.
    expect(ownerNote("0 open leads (fewest)", true)).toBe(
      "Picked automatically because you had the fewest open leads.",
    );
    expect(ownerNote("Moved by Kavya A. Fictional.", true, true)).toBe(
      "Reassigned by you.",
    );
    expect(ownerNote("Moved by Kavya A. Fictional.", true)).toBe(
      "Reassigned by Kavya A. Fictional.",
    );
    expect(ownerNote("1 open lead")).toBe(
      "Picked automatically because they were the only seller who could take it.",
    );
    expect(ownerNote("Speaks Hindi, covers Pune, 2 open leads (fewest)")).toBe(
      "Picked automatically because they speak Hindi, cover Pune and had the fewest open leads.",
    );
    expect(
      ownerNote(
        "Nobody free sells this product, speaks Hindi, 1 open lead (fewest)",
      ),
    ).toBe(
      "Picked automatically because they speak Hindi and had the fewest open leads. Nobody free sells this product.",
    );
    expect(
      ownerNote("Nobody free speaks Tamil; 3 open leads, the fewest."),
    ).toBe(
      "Picked automatically: nobody free speaks Tamil, so it went to whoever had the fewest open leads.",
    );
  });

  it("never shows the lead rules' shorthand", () => {
    // Redmi QA on production (14 Nov 2026): "webhook: asha fictional (rule 1)".
    expect(ownerNote("webhook: fictional seller (rule 1)")).toBe(
      "Given to Fictional Seller by lead rule 1.",
    );
    expect(
      ownerNote(
        "Rule 1: Fictional Seller away or at their limit, given by the lead rules",
      ),
    ).toBe(
      "Given out by the lead rules: the people its rule names were away or full.",
    );
    expect(ownerNote("No routing rule matched; given by the lead rules")).toBe(
      "Given out by the lead rules.",
    );
  });

  it("says who moved it and why it moved on", () => {
    expect(ownerNote("Moved by Suyash Kulkarni")).toBe(
      "Reassigned by Suyash Kulkarni.",
    );
    expect(ownerNote("No call in 15 minutes. 0 open leads (fewest)")).toBe(
      "Moved on after 15 min with no call. Picked automatically because they had the fewest open leads.",
    );
  });

  it("keeps notes that already read well, and has none for nothing", () => {
    const back = "Returning lead: back to Priya, who handled it before.";
    expect(ownerNote(back)).toBe(back);
    expect(ownerNote(null)).toBeNull();
    expect(ownerNote("  ")).toBeNull();
  });

  it("says how fast the first contact came, never that it was a call", () => {
    expect(firstContactWords(null, "2 h ago")).toBe(
      "Not called yet · came in 2 h ago",
    );
    // Calls the first contact does not count (a dialler's recording).
    expect(firstContactWords(null, "2 h ago", true)).toBe("Came in 2 h ago");
    // The owner's note or a WhatsApp counts as the first contact too.
    expect(firstContactWords(0, "")).toBe(
      "First contact within a minute of coming in",
    );
    expect(firstContactWords(5, "")).toBe(
      "First contact 5 min after it came in",
    );
    expect(firstContactWords(130, "")).toBe(
      "First contact 2 hours after it came in",
    );
    expect(firstContactWords(60 * 24 * 3, "")).toBe(
      "First contact 3 days after it came in",
    );
  });
});

it("parts a lead's notes with one mark, not a full stop and a mark", () => {
  expect(
    inOneLine([
      ownerNote("Moved by Kavya A. Fictional."),
      null,
      "First contact 5 min after it came in",
    ]),
  ).toBe(
    "Reassigned by Kavya A. Fictional · First contact 5 min after it came in",
  );
});
