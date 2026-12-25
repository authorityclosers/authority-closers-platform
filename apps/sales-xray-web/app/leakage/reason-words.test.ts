import { describe, expect, it } from "vitest";

import type {
  LeakageBasis,
  LeakageCheck,
  LeakageLead,
  LeakagePeriod,
  LeakageReason,
} from "./leakage-types";
import {
  bandsOf,
  calcOf,
  checkLines,
  checksTitle,
  doingOf,
  fromTo,
  leadsHref,
  groupNames,
  leadsPartWords,
  overWords,
  personSentence,
  ratePartWords,
  reasonStory,
  resultWords,
  mixWords,
  nowStory,
  quietStory,
  valuePartWords,
  wonWhen,
  waitWords,
  wayOf,
  workDayMinutes,
} from "./reason-words";

/** A figure is held on one line with fixed spaces; a reader sees plain ones. */
const plain = (text: string | null | undefined) =>
  (text ?? "").replaceAll("\u00a0", " ");

const quarter: LeakagePeriod = {
  key: "quarter",
  start: "2026-01-01",
  end: "2026-03-31",
  finished: true,
  monthly: true,
  days: 90,
};
const basis: LeakageBasis = {
  start: "2026-01-01",
  end: "2026-03-31",
  outcome_days: 30,
  leads: 900,
  paid: 90,
  not_paid: 700,
  no_result: 110,
  not_leads: 12,
  from_file: 0,
  calls: 800,
  calls_heard: 640,
  calls_rated: 600,
  need: 30,
  have: 60,
  hours: {
    set: true,
    days: [1, 2, 3, 4, 5, 6],
    start: "10:00",
    end: "19:00",
    days_off: [],
  },
  first_call_minutes: 15,
  first_call_set: true,
  grace_minutes: 15,
  quiet_days: 7,
  routine_tries: 6,
  value: 20000,
  value_from: "own",
  value_deals: 90,
  cut: false,
};

const reason = (own: Partial<LeakageReason> = {}): LeakageReason => ({
  key: "late_first_call",
  category: "process",
  state: "shown",
  amount: 80000,
  more_sales: 4,
  leads: 250,
  counted: 240,
  per_month: 80,
  open: 0,
  affected: { leads: 240, paid: 12, rate: 5, open: 0 },
  compared: { leads: 400, paid: 40, rate: 10, open: 0 },
  gap: 5,
  value: 20000,
  checks: [],
  figure: 420,
  figure_kind: "minutes",
  target: 15,
  bands: [],
  people: [],
  ...own,
});

describe("the calculation", () => {
  it("shows three numbers that multiply to the amount shown", () => {
    const calc = calcOf(reason(), quarter)!;
    expect(calc.parts.map((part) => [part.figure, part.word])).toEqual([
      ["80", "leads a month"],
      ["5", "more of 100 buy"],
      ["₹20,000", "one sale"],
    ]);
    const [leads, more, value] = calc.parts.map((part) =>
      Number(part.figure.replace(/[₹,]/g, "")),
    );
    expect((leads! * more! * value!) / 100).toBe(calc.amount);
  });

  it("holds for uneven numbers too, to the rupee", () => {
    const own = reason({
      per_month: 6.7,
      gap: 12.3,
      value: 21400,
      amount: Math.round((6.7 * 12.3 * 21400) / 100),
    });
    const calc = calcOf(own, quarter)!;
    const [leads, more, value] = calc.parts.map((part) =>
      Number(part.figure.replace(/[₹,]/g, "")),
    );
    expect(Math.round((leads! * more! * value!) / 100)).toBe(calc.amount);
  });

  it("is not drawn when the numbers do not make the amount, or there is none", () => {
    expect(calcOf(reason({ amount: 90000 }), quarter)).toBeNull();
    expect(
      calcOf(reason({ state: "few_leads", amount: null }), quarter),
    ).toBeNull();
    expect(calcOf(reason({ value: null }), quarter)).toBeNull();
  });

  it("is a month of leads for a quarter, and the leads themselves otherwise", () => {
    const week = { ...quarter, key: "week" as const, monthly: false };
    expect(calcOf(reason(), week)!.parts[0]!.word).toBe("leads");
    expect(overWords(quarter)).toBe("more a month");
    expect(overWords(week)).toBe("more this week");
  });

  it("says where each part comes from", () => {
    expect(leadsPartWords(reason(), quarter)).toEqual([
      "240 leads from 1 Jan to 31 Mar. That is 80 a month.",
      "10 more had an earlier problem too. They count there, so no lead is counted twice.",
    ]);
    const names = { withIt: "First call came late", without: "Called in time" };
    expect(ratePartWords(reason(), names, basis)).toEqual([
      "First call came late: 12 of 240 bought, so 5.0 of 100.",
      "Called in time: 40 of 400 bought, so 10.0 of 100.",
      "Leads from 1 Jan to 31 Mar, each with 30 days to buy.",
    ]);
    // Nobody at all is a plain 0.
    expect(
      ratePartWords(
        reason({ affected: { leads: 39, paid: 0, rate: 0, open: 0 } }),
        names,
        basis,
      )[0],
    ).toBe("First call came late: 0 of 39 bought, so 0 of 100.");
    // Open leads and an unlike mix are said, never hidden.
    const mixed = ratePartWords(
      reason({
        affected: { leads: 240, paid: 12, rate: 5, open: 3 },
        compared: { leads: 400, paid: 48, rate: 10, open: 1 },
      }),
      names,
      basis,
    ).join(" ");
    expect(mixed).toContain("48 of 400 bought. With the same courses");
    expect(mixed).toContain(
      "4 of them are still open. We count them as not bought.",
    );
    expect(valuePartWords(basis)).toEqual([
      "From your last 90 sales with an amount.",
      "Each course counts at its own price. Where it isn't clear which sale was lost, we take the lower one.",
    ]);
    expect(valuePartWords({ ...basis, value_from: "typical" })[0]).toContain(
      "The amount you set",
    );
  });
});

describe("the others in two rates", () => {
  it("are both said where they differ, so whoever divides finds the first", () => {
    expect(mixWords({ leads: 1870, paid: 333, rate: 16.2, open: 0 })).toBe(
      "17.8 as they came, 16.2 with the same courses, sources and salespeople.",
    );
  });

  it("are one where the others are the same kind of leads", () => {
    expect(mixWords({ leads: 400, paid: 40, rate: 10, open: 0 })).toBeNull();
    expect(mixWords({ leads: 0, paid: 0, rate: 0, open: 0 })).toBeNull();
  });
});

describe("leads that waited", () => {
  it("are quiet, or wait for a call they were promised", () => {
    const quiet = { state: "shown" as const, amount: 388143, leads: 105 };
    expect(
      quietStory({
        ...quiet,
        rate: 23.1,
        left_rate: 10.9,
        gap: 12.2,
        value: 1,
      }),
    ).toBe(
      "105 leads went quiet or still wait for a promised call. When such leads got a call again, 23.1 of 100 bought. The ones left alone: 10.9.",
    );
    expect(
      quietStory({
        ...quiet,
        leads: 1,
        rate: null,
        left_rate: null,
        gap: null,
        value: null,
      }),
    ).toBe("1 lead went quiet or still waits for a promised call.");
  });

  it("and bought after all, in a time of their own", () => {
    const won = { leads: 29, amount: 880000, no_amount: 0, parts: [] };
    expect(wonWhen({ ...won, start: "2026-09-24", end: "2026-12-23" })).toBe(
      "Sales made 24 Sept to 23 Dec",
    );
    expect(wonWhen({ ...won, start: null, end: null })).toBeNull();
  });
});

describe("how sure it is", () => {
  const check = (
    key: LeakageCheck["key"],
    ok: boolean | null,
    have: number | null = null,
    need: number | null = null,
  ): LeakageCheck => ({ key, ok, have, need });

  it("is a ticked list with the numbers behind it", () => {
    const lines = checkLines(
      reason({
        checks: [
          check("affected", true, 240, 30),
          check("compared", true, 400, 30),
          check("results", true, 92.4, 80),
          check("gap", true),
          check("sellers", true),
          check("halves", true),
          check("value", true, 90, 5),
        ],
      }),
      basis,
    );
    expect(lines.every((line) => line.state === "yes")).toBe(true);
    expect(lines.map((line) => [line.text, line.value ?? ""])).toEqual([
      ["Leads with a result", "240"],
      ["Others to compare", "400"],
      ["Bought or closed by now", "92 of 100"],
      ["Too clear to be luck", ""],
      ["True whoever sells", ""],
      ["True early and later", ""],
      ["Sales with an amount", "90"],
    ]);
    expect(checksTitle("shown")).toBe("How sure we are");
  });

  it("says what is still missing while there is no amount", () => {
    const lines = checkLines(
      reason({
        state: "few_leads",
        amount: null,
        checks: [
          check("affected", false, 13, 30),
          check("compared", null, 73, 30),
          check("results", null, 0, 80),
          check("gap", null),
          check("sellers", null),
          check("halves", null),
          check("value", null, 2, 5),
        ],
      }),
      { ...basis, value: null, value_from: null, value_deals: 2 },
    );
    expect(lines.map((line) => [line.state, line.text, line.value])).toEqual([
      ["no", "Leads that count here, with a result", "13 of 30"],
      ["yes", "Others to compare", "73"],
      ["no", "Sales with an amount", "2 of 5"],
      ["later", "Then: is it clear, and true for everyone?", undefined],
    ]);
    expect(checksTitle("few_leads")).toBe("What ₹ still needs");
  });

  it("says why a page with many leads counts so few of them", () => {
    const lines = checkLines(
      reason({
        state: "few_leads",
        amount: null,
        leads: 349,
        counted: 10,
        checks: [
          check("affected", false, 0, 30),
          check("compared", null, 73, 30),
          check("results", null, 100, 80),
        ],
      }),
      basis,
    );
    expect(lines.map((line) => [line.text, line.value, line.note])).toEqual([
      [
        "Leads that count here, with a result",
        "0 of 30",
        "339 more had an earlier problem too. They count there, so no lead is counted twice.",
      ],
      ["Others to compare", "73", undefined],
      // "Bought or closed: 100 of 100" would be about other leads.
    ]);
  });

  it("says plainly when there is no difference", () => {
    const lines = checkLines(
      reason({ state: "no_gap", amount: null, checks: [check("gap", false)] }),
      basis,
    );
    expect(lines).toEqual([
      {
        key: "gap",
        state: "no",
        text: "They bought just as often as the others",
      },
    ]);
  });
});

describe("words", () => {
  it("says a wait in work time", () => {
    expect(plain(waitWords(45))).toBe("45 min");
    expect(plain(waitWords(409))).toBe("6 h 49 m");
    expect(plain(waitWords(2700, 540))).toBe("5 work days");
    expect(workDayMinutes(basis.hours)).toBe(540);
  });

  it("tells every reason in one plain sentence", () => {
    expect(
      plain(
        reasonStory("late_first_call", { leads: 250, figure: 420, target: 15 }),
      ),
    ).toBe(
      "Their first call usually came 7 h after they asked. Your limit is 15 min.",
    );
    expect(reasonStory("objection_price", { leads: 9 })).toBe(
      "They said “Too expensive” and got no clear answer.",
    );
    expect(plain(reasonStory("skill_17", { leads: 9, figure: 2 }))).toBe(
      "This part of the call was weak, usually scored 2 of 5.",
    );
    expect(reasonStory("something_new", { leads: 9 })).toBe("");
  });

  it("names a skill's two sides by how they were done, not by the skill", () => {
    expect(groupNames("skill_17")).toEqual({
      withIt: "Weak",
      without: "Done well",
    });
    expect(groupNames("late_first_call").withIt).toBe("First call came late");
  });

  it("speaks of a person calmly, with their own number", () => {
    expect(
      plain(personSentence({ key: "late_first_call", leads: 12, figure: 330 })),
    ).toBe("First call usually comes 5 h 30 m after the lead.");
    expect(
      personSentence({ key: "never_called", leads: 1, figure: null }),
    ).toBe("1 lead never got a call.");
  });

  it("draws only as many bands as have leads, and no rate for a handful", () => {
    const bands = bandsOf({
      key: "late_first_call",
      bands: [
        { key: "in_time", leads: 400, paid: 40 },
        { key: "hour", leads: 9, paid: 0 },
        { key: "half_day", leads: 0, paid: 0 },
        { key: "later", leads: 100, paid: 4 },
      ],
    });
    expect(
      bands.map((band) => [plain(band.name), band.rate, band.few]),
    ).toEqual([
      ["In time", 10, false],
      ["Within 1 h", 0, true],
      ["Later", 4, false],
    ]);
  });
});

describe("one lead as proof", () => {
  const lead: LeakageLead = {
    lead_id: "l1",
    name: "Asha Example",
    course: "Course A",
    source: "website",
    arrived_at: "2026-02-02T15:40:00Z",
    counts_from: "2026-02-03T04:30:00Z",
    person_id: "p1",
    at: "2026-02-03T11:19:00Z",
    figure: 409,
    counted: true,
    result: "not_paid",
    result_at: "2026-02-20T06:00:00Z",
    lost_reason: "not_now",
    amount: null,
    submission_id: null,
    quote: null,
    start_ms: null,
    end_ms: null,
  };
  const asOf = "2026-03-31T12:00:00Z";

  it("has when it asked, when the clock started, the call and how late", () => {
    const way = wayOf(lead, "late_first_call", { asOf });
    expect(way.from).toEqual({ word: "Asked", at: lead.arrived_at });
    expect(way.to).toEqual({ word: "First call", at: lead.at });
    expect(plain(way.wait)).toBe("6 h 49 m");
    expect(plain(way.clock)).toBe("The clock started 3 Feb, 10:00 am");
  });

  it("counts a sale's way by India's days: past midnight is another day", () => {
    const took = (arrived_at: string, result_at: string) =>
      plain(
        wayOf({ ...lead, arrived_at, result_at }, "won_back", { asOf }).wait,
      );
    // 10 am and 6 pm in India.
    expect(took("2026-02-03T04:30:00Z", "2026-02-03T12:30:00Z")).toBe(
      "same day",
    );
    // 11 pm, then 9 am the next morning: two dates stand beside it.
    expect(took("2026-02-03T17:30:00Z", "2026-02-04T03:30:00Z")).toBe("1 day");
    // Written down before the enquiry came in: no length to tell.
    expect(took("2026-02-04T03:30:00Z", "2026-02-01T03:30:00Z")).toBe("");
  });

  it("leaves out a moment the answer doesn't have", () => {
    const bare = {
      ...lead,
      arrived_at: "",
      counts_from: null,
      at: null,
      result_at: null,
    };
    expect(wayOf(bare, "late_first_call", { asOf })).toMatchObject({
      from: null,
      to: null,
      clock: null,
    });
    expect(wayOf(bare, "gone_quiet", { now: true, asOf })).toMatchObject({
      from: null,
      wait: null,
      to: { word: "Now", at: null },
    });
    const none = { ...quarter, start: "", end: "" };
    expect(fromTo(none)).toBeNull();
    expect(leadsPartWords(reason(), none)[0]).toBe(
      "240 leads. That is 80 a month.",
    );
    expect(
      ratePartWords(
        reason(),
        { withIt: "Late", without: "In time" },
        { ...basis, start: "", end: "" },
      ).at(-1),
    ).toBe("Each lead had 30 days to buy.");
    expect(
      nowStory(
        { key: "gone_quiet", leads: 2, from_file: 0, oldest_at: "?" },
        "gone_quiet",
      ),
    ).not.toContain("oldest");
  });

  it("says that a promised call never came", () => {
    expect(
      wayOf({ ...lead, figure: null }, "missed_promise", { asOf }).to?.word,
    ).toBe("No call came");
  });

  it("says a sale without a typed amount as a sale, never as ₹0", () => {
    expect(resultWords({ ...lead, result: "paid" })).toBe("Bought");
    expect(resultWords({ ...lead, result: "paid", amount: 26000 })).toBe(
      "Bought ₹26,000",
    );
    expect(resultWords(lead)).toBe("Didn't buy");
  });
});

describe("what to do", () => {
  const waits = [
    { key: "never_called", leads: 41, from_file: 0, oldest_at: null },
  ];

  it("offers at most two buttons, and settings only to who may change them", () => {
    const manager = doingOf("late_first_call", false, {
      act_now: waits,
      can_manage: true,
    } as never);
    expect(manager.map((doing) => doing.label)).toEqual([
      "Call the 41 waiting now",
      "Who gets new leads",
    ]);
    const other = doingOf("late_first_call", false, {
      act_now: waits,
      can_manage: false,
    } as never);
    expect(other.map((doing) => doing.key)).toEqual(["now"]);
  });

  const everyone = { person: null, course: null, source: null };

  it("opens All Leads for the leads that wait, not today's calls", () => {
    const all = "/leads?tab=all&stage=open&view=all";
    expect(leadsHref("unassigned", everyone)).toBe(
      `${all}&who=unassigned&side=inbound`,
    );
    expect(leadsHref("no_next_step", everyone)).toBe(
      `${all}&due=none&side=inbound`,
    );
    expect(leadsHref("missed_promise", everyone)).toBe(
      `${all}&due=late&side=inbound`,
    );
  });

  it("starts calling with the ones nobody called yet", () => {
    expect(leadsHref("never_called", everyone)).toBe(
      "/leads?view=to_call&contact=never&side=inbound",
    );
  });

  it("keeps the person and the course the report is about", () => {
    expect(
      leadsHref("no_next_step", {
        ...everyone,
        person: "made-up-person",
        course: "Evening & weekend",
      }),
    ).toBe(
      "/leads?tab=all&stage=open&view=all&due=none&side=inbound&who=team&seller=made-up-person&interest=Evening+%26+weekend",
    );
  });

  it("has no door into Leads where Leads can't show the same leads", () => {
    expect(leadsHref("gone_quiet", everyone)).toBeNull();
    expect(leadsHref("recovery", everyone)).toBeNull();
    const source = { ...everyone, source: "Made-up fair" };
    expect(leadsHref("no_next_step", source)).toBeNull();
    expect(
      doingOf(
        "never_called",
        true,
        { act_now: waits, can_manage: true } as never,
        source,
      ).map((doing) => doing.key),
    ).toEqual(["lead_rules"]);
  });
});
