import { describe, expect, it } from "vitest";

import {
  dayWords,
  lastDay,
  mergeName,
  pairFacts,
  pairName,
  pairReason,
  reasonWords,
  shortNames,
  type DuplicateLead,
} from "./duplicates-client";

const lead = (more: Partial<DuplicateLead> = {}): DuplicateLead => ({
  lead_id: "one",
  name: "Asha Verma",
  company: null,
  city: null,
  phone_last4: null,
  phone: null,
  email: null,
  stage_label: "New lead",
  owner_person_id: null,
  owner_name: null,
  source_label: "Website form",
  received_at: "2026-12-14T06:00:00Z",
  activity: null,
  ...more,
});

describe("why two leads stand here", () => {
  it("says the strongest reasons in plain words", () => {
    expect(
      pairReason({
        reasons: ["same phone number", "names 71% alike", "same city"],
        against: [],
      }),
    ).toBe("Same phone number, similar names");
    // What speaks against it takes the second reason's place.
    expect(
      pairReason({
        reasons: ["same email", "same name"],
        against: ["different phones", "different names"],
      }),
    ).toBe("Same email, but different phones");
  });

  it("turns the engine's own words into a salesperson's", () => {
    expect(reasonWords("names 96% alike")).toBe("almost the same name");
    expect(reasonWords("same last 10 digits of the phone")).toBe(
      "same phone number",
    );
    expect(reasonWords("same email apart from a typo")).toBe(
      "same email with a typo",
    );
    expect(reasonWords("same work email domain (example.com)")).toBe(
      "both write from example.com",
    );
    // One the server adds later is said as the server says it.
    expect(reasonWords("same shoe size")).toBe("same shoe size");
  });

  it("never says one reason twice", () => {
    expect(
      pairReason({
        reasons: ["same phone number", "same last 10 digits of the phone"],
        against: [],
      }),
    ).toBe("Same phone number");
  });
});

describe("names", () => {
  it("says one name once, whatever its capitals", () => {
    expect(pairName("Kabir Malhotra", "kabir  malhotra")).toBe(
      "Kabir Malhotra",
    );
    expect(pairName("Asha Verma", "Asha V")).toBe("Asha Verma and Asha V");
    expect(mergeName({ kept_name: "Asha Verma", merged_name: "Asha V" })).toBe(
      "Asha V into Asha Verma",
    );
  });

  it("keeps whole names where two sellers share a first name", () => {
    expect(shortNames(["Rahul Example", "Priya Sample"])).toEqual([
      "Rahul",
      "Priya",
    ]);
    expect(shortNames(["Rahul Example", "Rahul Sample"])).toEqual([
      "Rahul Example",
      "Rahul Sample",
    ]);
  });
});

describe("days", () => {
  it("are India's, also just after midnight there", () => {
    // 21 Jan, 00:10 in India.
    expect(lastDay("2027-01-20T18:40:00Z")).toBe("21 Jan");
    const now = new Date("2026-12-23T08:00:00Z");
    expect(dayWords("2026-12-13T18:40:00Z", now)).toBe("14 Dec");
    expect(dayWords("2025-12-13T18:40:00Z", now)).toBe("14 Dec 2025");
    expect(dayWords("", now)).toBe("");
  });
});

describe("two leads side by side", () => {
  const now = new Date("2026-12-23T08:00:00Z");

  it("says what both say once, and leaves out what neither says", () => {
    const facts = pairFacts(
      {
        first: lead({ city: "Pune", phone_last4: "0142", activity: 6 }),
        second: lead({
          city: "pune",
          phone_last4: "0142",
          email: "asha@example.com",
          activity: 0,
        }),
        against: [],
      },
      now,
    );
    expect(facts.map(({ key }) => key)).toEqual([
      "phone",
      "email",
      "city",
      "stage",
      "source",
      "came",
      "work",
    ]);
    const of = (key: string) => facts.find((fact) => fact.key === key)!;
    expect(of("phone")).toMatchObject({ first: "••• 0142", same: true });
    expect(of("city").same).toBe(true);
    expect(of("email")).toMatchObject({ first: null, same: false });
    expect(of("work")).toMatchObject({ first: "6 times", second: "Not yet" });
  });

  it("doesn't call two numbers the same for their last four digits", () => {
    const [phone] = pairFacts(
      {
        first: lead({ phone_last4: "0142" }),
        second: lead({ phone_last4: "0142" }),
        against: ["different phones"],
      },
      now,
    );
    expect(phone.same).toBe(false);
  });

  it("tells two sellers of one name apart", () => {
    const seller = (id: string) =>
      lead({ owner_person_id: id, owner_name: "Rahul Example" });
    const of = (first: string, second: string) =>
      pairFacts(
        { first: seller(first), second: seller(second), against: [] },
        now,
      ).find((fact) => fact.key === "seller")!;
    expect(of("r1", "r1").same).toBe(true);
    expect(of("r1", "r2").same).toBe(false);
  });
});
