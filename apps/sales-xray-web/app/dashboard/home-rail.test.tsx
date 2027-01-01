// @vitest-environment happy-dom
import { ListChecks } from "lucide-react";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { HomeRail, usePlateCount, type RailPlate } from "./home-rail";
import { NowPlate, TeamPlate, lateBy, withoutCalls } from "./home-plates";
import { nextFollowUps } from "./seller-home";

vi.mock("../telemetry-controls", () => ({ trackControlGesture: vi.fn() }));

let root: Root;
let box: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  sessionStorage.clear();
  box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.unstubAllGlobals();
});

const names = () =>
  [...box.querySelectorAll("nav button")].map((one) => one.textContent);
const plate = (key: string, body: RailPlate["body"]): RailPlate => ({
  key,
  name: key,
  icon: ListChecks,
  body,
});
const settle = () => act(async () => new Promise((done) => setTimeout(done)));

it("gives a plate with nothing on it no name and no room, until there is something", async () => {
  let fill: (is: boolean) => void = () => {};
  function Later() {
    const [is, set] = useState(false);
    fill = set;
    return is ? <p>here</p> : null;
  }
  await act(async () =>
    root.render(
      <HomeRail
        id="a"
        label="Today"
        plates={[
          plate("One", <p>1</p>),
          plate("Two", <Later />),
          plate("Three", <p>3</p>),
        ]}
      />,
    ),
  );
  expect(names()).toEqual(["One", "Three"]);
  expect(box.querySelector<HTMLElement>('[data-plate="Two"]')?.hidden).toBe(
    true,
  );
  await act(async () => fill(true));
  await settle();
  expect(names()).toEqual(["One", "Two", "Three"]);
  // One plate alone needs no name over it; none at all, no rail.
  await act(async () =>
    root.render(
      <HomeRail id="a" label="Today" plates={[plate("One", <p>1</p>)]} />,
    ),
  );
  expect(names()).toEqual([]);
});

it("says how many wait on a plate, and opens where it was left", async () => {
  function Waits() {
    usePlateCount(4);
    return <p>four</p>;
  }
  sessionStorage.setItem("sx:home-rail:b", "Two");
  await act(async () =>
    root.render(
      <HomeRail
        id="b"
        label="Today"
        plates={[plate("One", <p>1</p>), plate("Two", <Waits />)]}
      />,
    ),
  );
  expect(names()).toEqual(["One", "4Two"]);
  expect(box.querySelector('nav [aria-current="true"]')?.textContent).toBe(
    "4Two",
  );
});

const NOW = Date.parse("2026-12-14T15:00:00+05:30");
const lead = (id: string, name: string, more: object = {}) =>
  ({
    lead_id: id,
    name,
    stage: "new",
    interest: null,
    company: null,
    city: null,
    owner_name: null,
    owner_person_id: null,
    next_action_at: "2026-12-14T09:00:00+05:30",
    created_at: "2026-12-14T14:40:00+05:30",
    ...more,
  }) as never;
const job = (key: string, count: number) =>
  ({ key, label: key, count, href: `/leads?${key}` }) as never;

it("shows one person to call, and the next one at a tap", async () => {
  const onCall = vi.fn();
  const draw = (said: "late" | null, jobs: never[]) =>
    act(async () =>
      root.render(
        <NowPlate
          jobs={jobs}
          said={said}
          late={[lead("a", "Asha Rao"), lead("b", "Ravi Shah")]}
          fresh={[]}
          now={NOW}
          onCall={onCall}
          onWrite={() => {}}
          onOpen={() => {}}
        />,
      ),
    );
  await draw(null, [job("late", 2), job("unowned", 3)]);
  expect(box.textContent).toContain("Asha Rao");
  expect(box.textContent).toContain("6 h late");
  expect(box.textContent).not.toContain("Ravi Shah");
  await act(async () =>
    box.querySelector<HTMLElement>('[aria-label="Next person"]')!.click(),
  );
  expect(box.textContent).toContain("Ravi Shah");
  await act(async () =>
    [...box.querySelectorAll("button")]
      .find((one) => one.textContent === "Call Ravi")!
      .click(),
  );
  expect(onCall).toHaveBeenCalledWith(
    expect.objectContaining({ lead_id: "b" }),
  );
  // The picture on top is about the late ones: they are not said twice.
  await draw("late", [job("late", 2), job("unowned", 3)]);
  expect(box.textContent).toBe("3leads with no owner");
  await draw("late", [job("late", 2)]);
  expect(box.childElementCount).toBe(0);
});

it("says how late in one part", () => {
  expect(lateBy("2026-12-14T14:20:00+05:30", NOW)).toBe("40 min late");
  expect(lateBy("2026-12-11T14:20:00+05:30", NOW)).toBe("3 days late");
  expect(lateBy(null, NOW)).toBe("Late");
});

const side = (more: object = {}) => ({
  attempted: 0,
  connected: 0,
  interested: 0,
  meetings: 0,
  won: 0,
  ...more,
});
const seller = (name: string, inbound: object) => ({
  person_id: name,
  name,
  photo_url: null,
  inbound: side(inbound),
  cold: side(),
});
const company = (calls: number, called = true) =>
  ({
    called,
    leads: 40,
    week: [
      { day: "2026-12-13", calls, connected: 0, won: 0, leads: 1 },
      { day: "2026-12-14", calls: 0, connected: 0, won: 0, leads: 5 },
    ],
  }) as never;

it("tells a company that sells without phone calls what its leads did", async () => {
  expect(withoutCalls(company(0), 0)).toBe(true);
  expect(withoutCalls(company(0, false), 0)).toBe(true);
  expect(withoutCalls(company(9), 0)).toBe(false);
  expect(withoutCalls(company(0), 3)).toBe(false);
  const draw = (sellers: object[], of: never, calls = 0) =>
    act(async () =>
      root.render(
        <TeamPlate
          effort={
            {
              sellers,
              inbound: side({ attempted: calls }),
              cold: side(),
            } as never
          }
          company={of}
          held={new Map([["Ravi", 2]])}
          me={null}
          now={NOW}
          onOpen={() => {}}
        />,
      ),
    );
  const people = [seller("Asha", { won: 1 }), seller("Ravi", {})];
  await draw(people, company(0));
  expect(box.textContent).toContain("5");
  expect(box.textContent).toContain("New leads");
  expect(box.textContent).toContain("1 won");
  expect(box.textContent).toContain("2 late");
  expect(box.textContent).not.toMatch(/call|Not started/i);
  // One that does call, before its first call today: said once.
  await draw(people, company(9));
  expect(box.textContent).toContain("No calls yet today");
  expect(box.textContent).not.toContain("Not started");
  expect(box.querySelectorAll("tbody tr")).toHaveLength(1);
});

it("has both lead types' own follow-ups in one's day, soonest first", () => {
  const up = (id: string, at: string) => ({ lead_id: id, next_action_at: at });
  expect(
    nextFollowUps(
      {
        inbound: { upcoming: [up("b", "2026-12-14T12:00:00Z")] },
        cold: { upcoming: [up("a", "2026-12-14T10:00:00Z")] },
      } as never,
      "all",
    ).map((one) => [one.lead_id, one.side]),
  ).toEqual([
    ["a", "cold"],
    ["b", "inbound"],
  ]);
});
