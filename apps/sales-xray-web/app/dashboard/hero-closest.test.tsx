// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { LeadRow } from "../leads/leads-client";
import { closestPicture, closestWords } from "./hero-closest";
import {
  arcLook,
  dragOf,
  frontAt,
  heldPos,
  placeOf,
  settleAt,
  spotOf,
  wayTo,
} from "./hero-closest-arc";
import { planCard, wrap } from "./hero-closest-card";
import {
  closeness,
  closestOf,
  daysTo,
  firstName,
  personOf,
  whenOf,
} from "./hero-closest-rule";
import type { HeroAct, HeroData } from "./hero-types";

const NOW = new Date("2026-12-25T15:00:00+05:30");
const at = (days: number, clock = "11:00") => {
  const day = new Date(NOW.getTime() + days * 86_400_000)
    .toISOString()
    .slice(0, 10);
  return new Date(`${day}T${clock}:00+05:30`).toISOString();
};
const lead = (name: string, more: Partial<LeadRow> = {}): LeadRow =>
  ({
    lead_id: `id-${name}`,
    revision: 3,
    name,
    company: null,
    city: "Baner",
    interest: "8 kW rooftop",
    stage: "interested",
    stage_label: "Interested",
    owner_person_id: "p1",
    owner_name: "rohit pawar",
    phone_last4: "1234",
    next_action_at: null,
    next_action_note: null,
    last_contact_at: at(-2),
    test_data: false,
    ...more,
  }) as LeadRow;

const data = (near: LeadRow[], more: Partial<HeroData> = {}): HeroData => ({
  now: NOW.getTime(),
  side: "all",
  month: {
    month: "2026-12",
    days: 31,
    today: 25,
    left: 7,
    target: 2_500_000,
    sets: true,
    won: 1_590_000,
    sales: 10,
    daily: null,
    unset: 0,
    salesToGo: 6,
  },
  money: null,
  moneyKnown: false,
  near,
  late: null,
  calls: null,
  waiting: 0,
  company: null,
  ...more,
});

describe("who is nearest to buying", () => {
  it("counts days as India's calendar does", () => {
    // 23:50 and 00:10 in India are two days, twenty minutes apart.
    const late = new Date("2026-12-24T23:50:00+05:30");
    expect(daysTo("2026-12-25T00:10:00+05:30", late)).toBe(1);
    expect(daysTo("2026-12-24T00:10:00+05:30", late)).toBe(0);
    expect(daysTo("nonsense", late)).toBeNull();
    expect(daysTo(null, late)).toBeNull();
  });

  it("goes by stage, last talk and next promise, 100 at most", () => {
    const score = (more: Partial<LeadRow>) => closeness(lead("x", more), NOW);
    expect(score({ last_contact_at: at(0), next_action_at: at(1) })).toBe(100);
    expect(
      score({
        stage: "follow_up",
        last_contact_at: at(0),
        next_action_at: at(1),
      }),
    ).toBe(60);
    expect(score({ last_contact_at: at(-3) })).toBe(64);
    expect(score({ last_contact_at: at(-6) })).toBe(54);
    expect(score({ last_contact_at: at(-14) })).toBe(46);
    expect(score({ last_contact_at: at(-20) })).toBe(40);
    expect(score({ last_contact_at: at(-60) })).toBe(0);
    expect(score({ last_contact_at: null })).toBe(40);
    expect(score({ last_contact_at: null, next_action_at: at(-2) })).toBe(66);
    expect(score({ last_contact_at: null, next_action_at: at(-9) })).toBe(44);
    expect(score({ last_contact_at: null, next_action_at: at(5) })).toBe(58);
    expect(score({ last_contact_at: null, next_action_at: at(20) })).toBe(48);
  });

  it("takes six, each once, no test lead and no other stage", () => {
    const many = Array.from({ length: 9 }, (_, n) =>
      lead(`n${n}`, { last_contact_at: at(-n) }),
    );
    const picked = closestOf(
      [
        ...many,
        many[0],
        lead("test", { test_data: true, last_contact_at: at(0) }),
        lead("new", { stage: "new", last_contact_at: at(0) }),
      ],
      NOW,
    );
    expect(picked.map(({ name }) => name)).toEqual([
      "n0",
      "n1",
      "n2",
      "n3",
      "n4",
      "n5",
    ]);
  });

  it("keeps one order for equals, whatever order they came in", () => {
    const same = [lead("b"), lead("a"), lead("c")];
    const names = (rows: LeadRow[]) =>
      closestOf(rows, NOW).map(({ name }) => name);
    expect(names(same)).toEqual(["a", "b", "c"]);
    expect(names([...same].reverse())).toEqual(["a", "b", "c"]);
  });

  it("says the time that matters, and marks what asks for a hand", () => {
    const say = (more: Partial<LeadRow>) => whenOf(lead("x", more), NOW);
    expect(say({ next_action_at: at(-1) })).toEqual({
      when: "Was due yesterday",
      alert: true,
    });
    expect(say({ next_action_at: at(-4) }).when).toBe("4 days late");
    expect(say({ next_action_at: at(0, "10:00") }).when).toBe("Was due today");
    expect(say({ next_action_at: at(0, "16:30") })).toEqual({
      when: "Due today, 4:30 pm",
      alert: false,
    });
    expect(say({ last_contact_at: at(-2) })).toEqual({
      when: "2 days quiet",
      alert: true,
    });
    expect(say({ last_contact_at: at(-1) }).when).toBe("Talked yesterday");
    expect(say({ last_contact_at: at(0) }).when).toBe("Talked today");
    expect(say({ last_contact_at: null }).when).toBe("Not talked yet");
  });

  it("says what they wait for in the seller's words, else their stage", () => {
    expect(personOf(lead("asha rao"), NOW)).toMatchObject({
      name: "Asha Rao",
      about: "8 kW rooftop, Baner",
      waits: "Interested",
      seller: { id: "p1", name: "Rohit Pawar" },
      reach: true,
    });
    const other = lead("x", {
      next_action_note: "  Send the\nquote ",
      interest: null,
      city: null,
      owner_person_id: null,
      phone_last4: null,
    });
    expect(personOf(other, NOW)).toMatchObject({
      about: "",
      waits: "Send the quote",
      seller: null,
      reach: false,
    });
  });

  it("calls them by a name that fits a button", () => {
    expect(firstName("Ashwini Deshmukh")).toBe("Ashwini");
    expect(firstName("Dr. Arun Mehta")).toBe("Dr. Arun");
    expect(firstName("Venkatanarasimharajuvaripeta S")).toBe("");
    expect(firstName("98200 12345")).toBe("");
  });
});

describe("the arc", () => {
  const phone = arcLook(390, 380, false);
  const computer = arcLook(880, 540, true);

  it("has each person in front once round, on any screen", () => {
    for (const wide of [false, true])
      for (const people of [1, 2, 3, 4, 5, 6])
        for (let pos = 0; pos < people; pos += 1) {
          const places = Array.from({ length: people }, (_, n) =>
            placeOf(n, pos, people, wide),
          );
          expect(places.filter((place) => place === 0)).toHaveLength(1);
          expect(places.indexOf(0)).toBe(frontAt(pos, people));
        }
  });

  it("goes round without an end from three on, and stops at two", () => {
    expect(frontAt(7, 6)).toBe(1);
    expect(frontAt(-1, 6)).toBe(5);
    expect(heldPos(-1, 6)).toBe(-1);
    expect(heldPos(-1, 2)).toBe(0);
    expect(heldPos(3, 2)).toBe(1);
    expect(wayTo(5, 0, 6)).toBe(-1);
    expect(wayTo(1, 12, 6)).toBe(13);
    expect(wayTo(1, 0, 2)).toBe(1);
  });

  it("nobody jumps from one end to the other in sight", () => {
    for (const [look, wide] of [
      [phone, false],
      [computer, true],
    ] as const)
      for (const people of [3, 4, 5, 6])
        for (let pos = 0; pos < people; pos += 0.01) {
          const here = placeOf(0, pos, people, wide);
          const next = placeOf(0, pos + 0.01, people, wide);
          if (Math.abs(next - here) < 0.5) continue;
          expect(spotOf(here, people, look).seen).toBeLessThan(0.05);
          expect(spotOf(next, people, look).seen).toBeLessThan(0.05);
        }
  });

  it("the front card is whole on the screen, those beside only peek in", () => {
    for (const width of [360, 375, 390, 430]) {
      const { card, front } = arcLook(width, 360, false);
      expect(front.x - card.w / 2).toBeGreaterThan(40);
      expect(front.x + card.w / 2).toBeLessThan(width - 40);
      expect(dragOf(arcLook(width, 360, false))).toBeGreaterThan(card.w / 2);
    }
  });

  it("on a computer everyone seen stands whole, at any width", () => {
    for (let width = 300; width <= 1200; width += 20) {
      const look = arcLook(width, 440, true);
      // Never so small that its words are not read.
      expect(look.card.h).toBeGreaterThanOrEqual(250);
      for (let place = 0; place < 5; place += 1) {
        const spot = spotOf(place, 6, look);
        if (!spot.seen) continue;
        const near = look.far / (look.far - spot.z);
        const middle =
          look.eye.x + (spot.x - (look.eye.x - look.front.x)) * near;
        const half = (look.card.w / 2) * Math.cos(spot.ry) * near;
        // The arc runs on into the page's own margin, 36 px or more.
        if (place <= 2) expect(middle + half).toBeLessThan(width + 36);
      }
    }
  });

  it("settles on a person, one further at most for a quick finger", () => {
    expect(settleAt(1.3, 0, 6)).toBe(1);
    expect(settleAt(1.3, 3, 6)).toBe(2);
    expect(settleAt(1.3, 60, 6)).toBe(2);
    expect(settleAt(1.3, -60, 6)).toBe(0);
    expect(settleAt(1.2, 60, 2)).toBe(1);
  });
});

describe("the card's words", () => {
  // A letter is about half as wide as it is high.
  const measure = (text: string, size: number) => text.length * size * 0.55;
  const person = (more: object) => ({
    ...personOf(lead("Ashwini Deshmukh"), NOW),
    ...more,
  });

  it("breaks between words, inside one only when it alone is too wide", () => {
    const wide = (text: string) => text.length;
    expect(wrap("ab cd ef", 5, wide)).toEqual(["ab cd", "ef"]);
    expect(wrap("abcdefgh ij", 5, wide)).toEqual(["abcde", "fgh", "ij"]);
    expect(wrap("", 5, wide)).toEqual([]);
  });

  it.each([1, 1.3, 1.5])(
    "long names and big text never touch each other (text %s)",
    (text) => {
      for (const one of [
        person({}),
        person({
          name: "Venkatanarasimharajuvaripeta Subrahmanyam Chandrasekharan",
          about:
            "Commercial rooftop installation with batteries, Thiruvananthapuram",
          waits:
            "Send the revised quote for the second building and call him after the committee has met on Monday morning",
          seller: {
            id: "p",
            name: "Subrahmanyam Chandrasekharan Venkataraman",
          },
        }),
      ]) {
        const [w, h] = [216, 282];
        const plan = planCard(one, w, h, text, measure);
        const lines = [
          ...plan.name,
          ...plan.about,
          ...plan.waits,
          plan.when,
          ...(plan.seller ? [plan.seller] : []),
        ];
        lines.forEach((line, n) => {
          expect(measure(line.text, line.size)).toBeLessThanOrEqual(w);
          if (n)
            expect(line.y - lines[n - 1].y).toBeGreaterThan(line.size * 0.9);
        });
        expect(plan.name[0].y - plan.name[0].size * 0.8).toBeGreaterThan(0);
        expect(lines.at(-1)!.y).toBeLessThan(h - 8);
      }
    },
  );
});

it("says the sales still needed, or who is here when there is no target", () => {
  expect(closestWords(data([]), 6)).toEqual({
    head: "6 more sales",
    more: "₹9.1 L to go in 7 days",
  });
  const month = data([]).month!;
  expect(
    closestWords(data([], { month: { ...month, salesToGo: 1, left: 1 } }), 6),
  ).toEqual({ head: "1 more sale", more: "₹9.1 L to go in 1 day" });
  for (const other of [
    null,
    { ...month, target: null },
    { ...month, won: 2_600_000 },
    { ...month, salesToGo: null },
  ])
    expect(closestWords(data([], { month: other }), 4)).toEqual({
      head: "4 close to buying",
      more: null,
    });
});

it("is not in the deck with nobody to show", () => {
  expect(closestPicture.has(data([]))).toBe(false);
  expect(closestPicture.has(data([lead("n", { stage: "new" })]))).toBe(false);
  expect(closestPicture.has(data([lead("n")]))).toBe(true);
});

describe("the picture", () => {
  let host: HTMLDivElement;
  let root: Root;
  let acts: HeroAct[];
  let told: number[];
  /** What the deck round the picture would hear of a finger. */
  let deck: ReturnType<typeof vi.fn<() => void>>;
  const three = [
    lead("Asha Rao", { last_contact_at: at(0) }),
    lead("Bala Iyer", { last_contact_at: at(-3) }),
    lead("Chitra Sen", { last_contact_at: at(-6) }),
  ];
  const draw = (near = three, active = true) =>
    act(async () =>
      root.render(
        <div onPointerDown={deck}>
          <closestPicture.Picture
            data={data(near)}
            active={active}
            onAct={(next) => acts.push(next)}
            stage={null}
            live={false}
            tell={(word) => told.push(word)}
          />
        </div>,
      ),
    );
  const button = (name: string) =>
    Array.from(host.querySelectorAll("button")).find((one) =>
      (one.getAttribute("aria-label") ?? one.textContent)!.startsWith(name),
    )!;
  const tap = (name: string) => act(async () => button(name).click());
  const arc = () => host.querySelector<HTMLElement>('[role="group"]')!;
  const finger = (kind: string, x: number, time: number) => {
    const event = new PointerEvent(kind, {
      bubbles: true,
      cancelable: true,
      pointerId: 1,
      isPrimary: true,
      clientX: x,
      clientY: 200,
    });
    Object.defineProperty(event, "timeStamp", { value: time });
    return act(async () => void button("Asha").dispatchEvent(event));
  };

  beforeEach(() => {
    acts = [];
    told = [];
    deck = vi.fn();
    // No motion: the arc is where it goes at once.
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("reduce"),
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(390);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(380);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("calls and writes to the one in front", async () => {
    await draw();
    await tap("Call Asha Rao");
    await tap("WhatsApp Asha Rao");
    await tap("Asha Rao, 8 kW rooftop, Baner, Interested, Talked today");
    expect(acts).toEqual([
      { kind: "call", lead: three[0] },
      { kind: "whatsapp", lead: three[0] },
      { kind: "lead", lead: three[0] },
    ]);
  });

  it("a tap on a card beside brings it to the front, and opens nothing", async () => {
    await draw();
    await tap("Bala Iyer");
    expect(acts).toEqual([]);
    expect(told.at(-1)).toBe(1);
    await tap("Call Bala Iyer");
    expect(acts).toEqual([{ kind: "call", lead: three[1] }]);
  });

  it("a finger turns the arc, keeps it from the deck and opens nothing", async () => {
    await draw();
    await finger("pointerdown", 300, 0);
    await finger("pointermove", 200, 100);
    await finger("pointermove", 80, 200);
    await finger("pointerup", 80, 400);
    await tap("Asha Rao");
    expect(acts).toEqual([]);
    expect(told.at(-1)).toBe(1);
    expect(button("Call Bala Iyer")).toBeTruthy();
    expect(deck).not.toHaveBeenCalled();
    expect(arc().hasAttribute("data-hero-own")).toBe(true);
  });

  it("a small slip of the finger is still a tap", async () => {
    await draw();
    await finger("pointerdown", 300, 0);
    await finger("pointermove", 296, 50);
    await finger("pointerup", 296, 80);
    await tap("Asha Rao");
    expect(acts).toEqual([{ kind: "lead", lead: three[0] }]);
  });

  it("the arrow keys turn it and the focus goes along", async () => {
    await draw();
    const press = (key: string) =>
      act(
        async () =>
          void button("Asha").dispatchEvent(
            new KeyboardEvent("keydown", { key, bubbles: true }),
          ),
      );
    await press("ArrowRight");
    expect(document.activeElement).toBe(button("Bala"));
    await press("ArrowLeft");
    await press("ArrowLeft");
    expect(document.activeElement).toBe(button("Chitra"));
    expect(button("Chitra").tabIndex).toBe(0);
    expect(button("Asha").tabIndex).toBe(-1);
  });

  it("one alone doesn't turn: the deck has the finger", async () => {
    await draw(three.slice(0, 1));
    await finger("pointerdown", 300, 0);
    expect(deck).toHaveBeenCalledTimes(1);
    expect(arc().hasAttribute("data-hero-own")).toBe(false);
  });

  it("keeps the person in front when the list is read again", async () => {
    await draw();
    await tap("Bala Iyer");
    await draw([lead("Zoya Khan", { last_contact_at: at(0) }), ...three]);
    expect(button("Call Bala Iyer")).toBeTruthy();
    await draw([three[0]]);
    expect(button("Call Asha Rao")).toBeTruthy();
  });

  it("without a number it asks for one instead of calling", async () => {
    await draw([lead("Asha Rao", { phone_last4: null })]);
    expect(button("Call")).toBeUndefined();
    expect(button("WhatsApp")).toBeUndefined();
    await tap("Add a phone number for Asha");
    expect(acts[0]).toMatchObject({
      kind: "number",
      lead: { name: "Asha Rao" },
    });
  });

  it("names what is done, never who", async () => {
    await draw();
    const named = Array.from(
      host.querySelectorAll("[data-sx-feature]"),
      (one) =>
        `${one.getAttribute("data-sx-feature")}:${one.getAttribute("data-sx-value")}`,
    );
    expect(new Set(named)).toEqual(
      new Set([
        "home_hero_closest_act:show",
        "home_hero_closest_act:arrow",
        "home_hero_closest_act:call",
        "home_hero_closest_act:whatsapp",
      ]),
    );
  });
});
