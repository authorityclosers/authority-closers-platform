// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const replace = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, push: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/organisation/insights",
}));

import fixture from "../../review-fixture/insights/sandbox.json";
import { DEFAULT_FILTERS, parseInsights } from "./insights-data";
import { BarList, SkillSplit, TrendColumns } from "./insights-charts";
import { InsightsView } from "./insights-view";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
let fetchMock: ReturnType<typeof vi.fn>;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  replace.mockReset();
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function render(node: React.ReactNode) {
  await act(async () => {
    root.render(node);
  });
}

async function choose(view: string) {
  const button = Array.from(
    host.querySelectorAll<HTMLButtonElement>('[aria-label="View"] button'),
  ).find((item) => item.textContent === view);
  expect(button).toBeDefined();
  await act(async () => {
    button!.click();
  });
}

function returnedPeople(size: number) {
  const people = Array.from({ length: size }, (_, index) => ({
    ...fixture.overview.people[index % fixture.overview.people.length],
    key: `fictional-person-${index + 1}`,
    name: `Fictional person ${index + 1}`,
  }));
  return {
    ...fixture.overview,
    // A summary total is not a promise that additional rows were returned.
    totals: { ...fixture.overview.totals, people: 999 },
    people,
    facets: { ...fixture.overview.facets, people },
  };
}

const peopleSearch = () =>
  host.querySelector<HTMLInputElement>('input[type="search"]')!;
const peopleTable = () => host.querySelector('table[aria-label="People"]')!;
const peopleCards = () =>
  host.querySelector('[role="list"][aria-label="People"]')!;
const button = (name: string) =>
  Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find(
    (item) => item.textContent === name,
  )!;
// A filter's picker: its button reads the filter's name before the choice.
const picker = (name: string) =>
  Array.from(
    host.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="listbox"]'),
  ).find((item) => item.textContent?.startsWith(`${name} `)) ?? null;
async function pick(name: string, key: string) {
  await act(async () => picker(name)!.click());
  await act(async () =>
    host
      .querySelector<HTMLElement>(`[role="option"][data-key="${key}"]`)!
      .click(),
  );
}

async function searchPeople(value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(peopleSearch(), value);
    peopleSearch().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("leads from an empty Insights to every call, and then to a first one", async () => {
  const nothing = {
    ...fixture.overview,
    totals: { ...fixture.overview.totals, calls: 0 },
  };
  const page = (filters: typeof DEFAULT_FILTERS) => (
    <InsightsView
      key={filters.range}
      view="overview"
      filters={filters}
      initial={{ status: 200, body: nothing }}
      initialCalls={{ status: 200, body: fixture.calls }}
    />
  );
  await render(page(DEFAULT_FILTERS));
  expect(host.textContent).toContain("No calls with a report in this time");
  expect(button("Show all calls")).toBeDefined();
  await render(page({ ...DEFAULT_FILTERS, range: "all" }));
  expect(host.textContent).toContain("No call has a report yet");
  expect(button("Show all calls")).toBeUndefined();
  expect(host.querySelector('a[href="/analysis/new"]')?.textContent).toBe(
    "Analyse a call",
  );
});

it.each([51, 125])(
  "reaches all %i returned people in source order and folds with focus",
  async (size) => {
    const overview = returnedPeople(size);
    await render(
      <InsightsView
        view="people"
        filters={DEFAULT_FILTERS}
        initial={{ status: 200, body: overview }}
        initialCalls={{ status: 200, body: fixture.calls }}
      />,
    );
    const table = host.querySelector('table[aria-label="People"]')!;
    const cards = host.querySelector('[role="list"][aria-label="People"]')!;
    const toggle = Array.from(host.querySelectorAll("button")).find(
      (button) => button.textContent === "Show more",
    )!;
    expect(table.querySelectorAll("tbody tr")).toHaveLength(50);
    expect(cards.querySelectorAll('[role="listitem"]')).toHaveLength(50);
    expect(host.textContent).toContain(`Showing 50 of ${size} people`);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(
      document
        .getElementById(toggle.getAttribute("aria-controls")!)!
        .contains(table),
    ).toBe(true);

    await act(async () => toggle.click());
    expect(toggle.textContent).toBe("Show fewer");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(host.textContent).toContain(`Showing ${size} of ${size} people`);
    const names = overview.people.map((person) => person.name);
    expect(
      Array.from(
        table.querySelectorAll("tbody td:first-child button"),
        (button) => button.textContent,
      ),
    ).toEqual(names);
    expect(
      Array.from(
        cards.querySelectorAll("article button"),
        (button) => button.textContent,
      ),
    ).toEqual(names);
    expect(host.querySelector('a[href^="/organisation/people/"]')).toBeNull();

    const last = Array.from(
      table.querySelectorAll<HTMLButtonElement>("button"),
    ).find((button) => button.textContent === names.at(-1))!;
    last.focus();
    expect(document.activeElement).toBe(last);
    await act(async () => toggle.click());
    expect(document.activeElement).toBe(toggle);
    expect(toggle.textContent).toBe("Show more");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(table.querySelectorAll("tbody tr")).toHaveLength(50);
    expect(cards.querySelectorAll('[role="listitem"]')).toHaveLength(50);
    expect(table.textContent).not.toContain(names.at(-1));
    expect(fetchMock).not.toHaveBeenCalled();
  },
);

it("keeps the last returned person's profile and call-filter identity", async () => {
  const overview = {
    ...returnedPeople(65),
    source: "call",
    synthetic: false,
  };
  const last = overview.people.at(-1)!;
  // Exercise profile URL encoding independently of the displayed name.
  last.key = "fictional/person?65";
  fetchMock.mockImplementation(async (path: string) =>
    json(path.includes("/calls") ? fixture.calls : overview),
  );
  await render(
    <InsightsView
      view="people"
      filters={DEFAULT_FILTERS}
      initial={{ status: 200, body: overview }}
      initialCalls={{ status: 200, body: fixture.calls }}
    />,
  );
  const toggle = Array.from(host.querySelectorAll("button")).find(
    (button) => button.textContent === "Show more",
  )!;
  await act(async () => toggle.click());
  const profilePath = `/organisation/people/${encodeURIComponent(last.key)}`;
  const table = host.querySelector('table[aria-label="People"]')!;
  const cards = host.querySelector('[role="list"][aria-label="People"]')!;
  for (const surface of [table, cards]) {
    const profile = surface.querySelector(`a[href="${profilePath}"]`)!;
    expect(profile.getAttribute("aria-label")).toBe(
      `Open ${last.name}’s profile`,
    );
  }
  expect(fetchMock).not.toHaveBeenCalled();
  const person = Array.from(
    cards.querySelectorAll<HTMLButtonElement>("button"),
  ).find((button) => button.textContent === last.name)!;
  await act(async () => person.click());
  expect(new URL(window.location.href).searchParams.get("person")).toBe(
    last.key,
  );
  expect(new URL(window.location.href).searchParams.get("view")).toBe("people");
  expect(fetchMock).toHaveBeenCalledWith(
    "/v1/conversation/acquisition/insights?person=fictional%2Fperson%3F65",
    expect.objectContaining({ credentials: "same-origin" }),
  );
});

it.each([0, 1, 50])(
  "shows the returned count without expansion when there are %i people",
  async (size) => {
    await render(
      <InsightsView
        view="people"
        filters={DEFAULT_FILTERS}
        initial={{ status: 200, body: returnedPeople(size) }}
        initialCalls={{ status: 200, body: fixture.calls }}
      />,
    );
    // Owner bug #80: a short team has no search or count line to read.
    if (size > 8)
      expect(host.textContent).toContain(`Showing ${size} of ${size} people`);
    else {
      expect(host.textContent).not.toContain("Showing");
      expect(host.querySelector('input[type="search"]')).toBeNull();
    }
    expect(
      Array.from(host.querySelectorAll("button")).some(
        (button) =>
          button.textContent === "Show more" ||
          button.textContent === "Show fewer",
      ),
    ).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  },
);

it("matches names beyond 50, keeping duplicate identities, source order and figures", async () => {
  const overview = { ...returnedPeople(65), source: "call", synthetic: false };
  overview.people[1].name = "Casey Fixture";
  overview.people[54].name = "Casey Fixture";
  overview.people[64].name = "Casey Park";
  const matched = [
    overview.people[1],
    overview.people[54],
    overview.people[64],
  ];
  await render(
    <InsightsView
      view="people"
      filters={DEFAULT_FILTERS}
      initial={{ status: 200, body: overview }}
      initialCalls={{ status: 200, body: fixture.calls }}
    />,
  );
  expect(peopleSearch().closest("label")?.textContent).toBe("Search people");
  expect(button("Clear search").disabled).toBe(true);
  await act(async () => button("Show more").click());
  const beforeRows = Array.from(peopleTable().querySelectorAll("tbody tr"));
  const beforeCards = Array.from(peopleCards().querySelectorAll("article"));
  const figures = [1, 54, 64].map((index) => beforeRows[index].textContent);
  const cardFigures = [1, 54, 64].map(
    (index) => beforeCards[index].textContent,
  );
  await act(async () => button("Show fewer").click());

  await searchPeople("  CaSeY  ");
  expect(host.textContent).toContain("Matches: 3 of 65 people");
  expect(
    document.getElementById(peopleSearch().getAttribute("aria-describedby")!)
      ?.textContent,
  ).toBe("Matches: 3 of 65 people");
  expect(
    Array.from(
      peopleTable().querySelectorAll("tbody tr"),
      (row) => row.textContent,
    ),
  ).toEqual(figures);
  expect(
    Array.from(
      peopleCards().querySelectorAll("article"),
      (card) => card.textContent,
    ),
  ).toEqual(cardFigures);
  for (const surface of [peopleTable(), peopleCards()]) {
    expect(
      Array.from(
        surface.querySelectorAll('a[href^="/organisation/people/"]'),
        (link) => link.getAttribute("href"),
      ),
    ).toEqual(
      matched.map(
        (person) => `/organisation/people/${encodeURIComponent(person.key)}`,
      ),
    );
  }
  expect(host.textContent).toContain("65 with calls");
  expect(fetchMock).not.toHaveBeenCalled();
});

it.each([false, true])(
  "clearing name search restores expanded=%s and input focus without a read",
  async (expanded) => {
    await render(
      <InsightsView
        view="people"
        filters={DEFAULT_FILTERS}
        initial={{ status: 200, body: returnedPeople(65) }}
        initialCalls={{ status: 200, body: fixture.calls }}
      />,
    );
    if (expanded) await act(async () => button("Show more").click());
    const address = window.location.href;
    await searchPeople("Fictional person");
    expect(peopleTable().querySelectorAll("tbody tr")).toHaveLength(65);
    expect(peopleCards().querySelectorAll('[role="listitem"]')).toHaveLength(
      65,
    );
    expect(host.textContent).toContain("Matches: 65 of 65 people");
    expect(button("Show more")).toBeUndefined();
    expect(button("Show fewer")).toBeUndefined();
    expect(window.location.href).toBe(address);
    await act(async () => button("Clear search").click());
    expect(peopleSearch().value).toBe("");
    expect(document.activeElement).toBe(peopleSearch());
    expect(button("Clear search").disabled).toBe(true);
    const size = expanded ? 65 : 50;
    expect(peopleTable().querySelectorAll("tbody tr")).toHaveLength(size);
    expect(peopleCards().querySelectorAll('[role="listitem"]')).toHaveLength(
      size,
    );
    expect(host.textContent).toContain(`Showing ${size} of 65 people`);
    expect(
      button(expanded ? "Show fewer" : "Show more").getAttribute(
        "aria-expanded",
      ),
    ).toBe(String(expanded));
    expect(window.location.href).toBe(address);
    expect(fetchMock).not.toHaveBeenCalled();
  },
);

it("searches only names and clears a quiet empty result, including whitespace", async () => {
  await render(
    <InsightsView
      view="people"
      filters={DEFAULT_FILTERS}
      initial={{ status: 200, body: returnedPeople(65) }}
      initialCalls={{ status: 200, body: fixture.calls }}
    />,
  );
  for (const query of [
    "fictional-person-65",
    fixture.overview.people[0].team,
    "Missing name",
  ]) {
    await searchPeople(query);
    expect(host.textContent).toContain("No people match this name.");
    expect(host.textContent).toContain("Matches: 0 of 65 people");
    expect(peopleTable()).toBeNull();
    expect(peopleCards()).toBeNull();
  }
  await searchPeople("   ");
  expect(host.textContent).not.toContain("No people match this name.");
  expect(host.textContent).toContain("Showing 50 of 65 people");
  expect(button("Clear search").disabled).toBe(false);
  await act(async () => button("Clear search").click());
  expect(document.activeElement).toBe(peopleSearch());
  expect(button("Clear search").disabled).toBe(true);
  expect(fetchMock).not.toHaveBeenCalled();
});

it.each(["person", "team"])(
  "keeps the searched last person's %s filter action",
  async (filter) => {
    const overview = {
      ...returnedPeople(65),
      source: "call",
      synthetic: false,
    };
    const last = overview.people.at(-1)!;
    last.key = "fictional/person?65";
    const team = overview.teams.find((item) => item.name === last.team)!;
    fetchMock.mockImplementation(async (path: string) =>
      json(path.includes("/calls") ? fixture.calls : overview),
    );
    await render(
      <InsightsView
        view="people"
        filters={DEFAULT_FILTERS}
        initial={{ status: 200, body: overview }}
        initialCalls={{ status: 200, body: fixture.calls }}
      />,
    );
    await searchPeople(last.name);
    expect(peopleTable().querySelectorAll("tbody tr")).toHaveLength(1);
    expect(peopleCards().querySelectorAll('[role="listitem"]')).toHaveLength(1);
    for (const surface of [peopleTable(), peopleCards()]) {
      expect(
        surface
          .querySelector('a[href^="/organisation/people/"]')
          ?.getAttribute("href"),
      ).toBe(`/organisation/people/${encodeURIComponent(last.key)}`);
    }
    expect(fetchMock).not.toHaveBeenCalled();
    const target = Array.from(
      peopleTable().querySelectorAll<HTMLButtonElement>("button"),
    ).find(
      (item) =>
        item.textContent === (filter === "person" ? last.name : last.team),
    )!;
    await act(async () => target.click());
    const key = filter === "person" ? last.key : team.key;
    expect(new URL(window.location.href).searchParams.get(filter)).toBe(key);
    expect(new URL(window.location.href).searchParams.get("view")).toBe(
      "people",
    );
    expect(fetchMock).toHaveBeenCalledWith(
      `/v1/conversation/acquisition/insights?${filter}=${encodeURIComponent(key)}`,
      expect.objectContaining({ credentials: "same-origin" }),
    );
  },
);

it("renders a seeded sandbox page whole, labelled synthetic, without reading", async () => {
  await render(
    <InsightsView
      filters={DEFAULT_FILTERS}
      initial={{ status: 200, body: fixture.overview }}
      initialCalls={{ status: 200, body: fixture.calls }}
    />,
  );
  const text = host.textContent ?? "";
  expect(text).toContain("Synthetic sandbox data");
  expect(text).toContain("The sales story");
  expect(text).toContain("Where calls move forward");
  expect(text).not.toContain("quoted");
  expect(text).toContain("of calls agreed a next step");
  expect(text).toContain("Calls over time");
  expect(text).toContain("Common mistakes");
  expect(text).toContain("not a score");
  // People and Calls are their own views, chosen at the top.
  expect(text).not.toContain("Skills by person");
  await choose("People");
  expect(host.textContent).toContain("Skills by person");
  expect(host.querySelector('a[href^="/organisation/people/"]')).toBeNull();
  expect(`${window.location.pathname}${window.location.search}`).toBe(
    "/organisation/insights?view=people",
  );
  await choose("Calls");
  expect(host.textContent).toContain("All calls");
  // Synthetic calls have no report page: nothing links to one.
  expect(host.querySelector('a[href^="/analysis/calls/"]')).toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();
  expect(picker("Team")).not.toBeNull();
});

it("puts a chosen filter in the address and reads it", async () => {
  fetchMock.mockImplementation(async (path: string) =>
    json(path.includes("/calls") ? fixture.calls : fixture.overview),
  );
  await render(
    <InsightsView
      filters={DEFAULT_FILTERS}
      initial={{ status: 200, body: fixture.overview }}
      initialCalls={{ status: 200, body: fixture.calls }}
    />,
  );
  expect(fetchMock).not.toHaveBeenCalled();
  expect(picker("Outcome")).not.toBeNull();
  // The page's step in the app stays on it, so Back still goes one step back.
  window.history.replaceState({ sxStep: 3 }, "");
  await pick("Outcome", "won");
  expect(window.history.state).toEqual({ sxStep: 3 });
  expect(picker("Outcome")?.getAttribute("data-value")).toBe("won");
  expect(`${window.location.pathname}${window.location.search}`).toBe(
    "/organisation/insights?outcome=won",
  );
  expect(fetchMock).toHaveBeenCalledWith(
    "/v1/conversation/acquisition/insights?outcome=won",
    expect.objectContaining({ credentials: "same-origin" }),
  );
  expect(replace).not.toHaveBeenCalled();
});

it("reads in the browser when the server could not, and links real calls", async () => {
  const real = {
    ...fixture.overview,
    source: "call",
    synthetic: false,
    teams: [],
    mistakes: [],
    facets: { ...fixture.overview.facets, teams: [] },
  };
  fetchMock.mockImplementation(async (path: string) =>
    path.includes("/calls")
      ? json({ ...fixture.calls, synthetic: false })
      : json(real),
  );
  await render(<InsightsView filters={{ ...DEFAULT_FILTERS, range: "30d" }} />);
  expect(fetchMock).toHaveBeenCalledWith(
    "/v1/conversation/acquisition/insights?range=30d",
    expect.objectContaining({ credentials: "same-origin" }),
  );
  expect(host.textContent).not.toContain("Synthetic sandbox data");
  expect(host.textContent).toContain("Skills needing work");
  expect(picker("Team")).toBeNull();
  // Real members open their profile from the people table.
  await choose("People");
  expect(host.querySelector('a[href^="/organisation/people/"]')).not.toBeNull();
  // Real calls open their report.
  await choose("Calls");
  expect(host.querySelector('a[href^="/analysis/calls/"]')).not.toBeNull();
});

it("tells a member the view is for owners and admins", async () => {
  fetchMock.mockResolvedValue(json({ detail: "no" }, 403));
  await render(<InsightsView filters={DEFAULT_FILTERS} />);
  expect(host.textContent).toContain(
    "Only owners and admins of this organisation can see Insights",
  );
});

it("prepares new calls, then reads the figures again", async () => {
  const before = { ...fixture.overview, pending: 120 };
  let refreshes = 0;
  fetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path.endsWith("/refresh")) {
      expect(init?.method).toBe("POST");
      refreshes += 1;
      return json({ projected: 120, pending: 0 });
    }
    if (path.includes("/calls")) return json(fixture.calls);
    return json({ ...fixture.overview, pending: 0 });
  });
  await render(
    <InsightsView
      filters={DEFAULT_FILTERS}
      initial={{ status: 200, body: before }}
      initialCalls={{ status: 200, body: fixture.calls }}
    />,
  );
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(refreshes).toBe(1);
  expect(
    fetchMock.mock.calls.some(
      ([path]) => path === "/v1/conversation/acquisition/insights",
    ),
  ).toBe(true);
  expect(host.textContent).not.toContain("Preparing");
});

it("never reads or refreshes in a review fixture", async () => {
  await render(
    <InsightsView
      fixture
      filters={DEFAULT_FILTERS}
      initial={{ status: 200, body: { ...fixture.overview, pending: 9 } }}
      initialCalls={{ status: 200, body: fixture.calls }}
    />,
  );
  expect(fetchMock).not.toHaveBeenCalled();
});

it("finishes preparing under React's development double effects", async () => {
  const { StrictMode } = await import("react");
  let refreshes = 0;
  fetchMock.mockImplementation(async (path: string) => {
    if (path.endsWith("/refresh")) {
      refreshes += 1;
      return json({ projected: 5, pending: 0 });
    }
    if (path.includes("/calls")) return json(fixture.calls);
    return json({ ...fixture.overview, pending: 0 });
  });
  await render(
    <StrictMode>
      <InsightsView
        filters={DEFAULT_FILTERS}
        initial={{ status: 200, body: { ...fixture.overview, pending: 5 } }}
        initialCalls={{ status: 200, body: fixture.calls }}
      />
    </StrictMode>,
  );
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
  expect(refreshes).toBeGreaterThanOrEqual(1);
  expect(host.textContent).not.toContain("Preparing");
});

it("never lets an older answer replace newer figures", async () => {
  let releaseOld: (() => void) | null = null;
  fetchMock.mockImplementation(async (path: string) => {
    if (path.includes("outcome=lost") && !path.includes("/calls"))
      await new Promise<void>((resolve) => {
        releaseOld = resolve;
      });
    const body = path.includes("/calls")
      ? fixture.calls
      : {
          ...fixture.overview,
          totals: {
            ...fixture.overview.totals,
            calls: path.includes("outcome=lost") ? 111 : 222,
          },
        };
    return json(body);
  });
  await render(
    <InsightsView
      filters={DEFAULT_FILTERS}
      initial={{ status: 200, body: fixture.overview }}
      initialCalls={{ status: 200, body: fixture.calls }}
    />,
  );
  await pick("Outcome", "lost");
  await pick("Outcome", "won");
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(host.querySelector("header")?.textContent).toContain("222 calls");
  await act(async () => {
    releaseOld?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(host.querySelector("header")?.textContent).toContain("222 calls");
  expect(host.querySelector("header")?.textContent).not.toContain("111 calls");
});

it("keeps paged charts visible when a new range or filter returns fewer rows", async () => {
  const data = parseInsights(fixture.overview);
  await render(<TrendColumns points={data.trend} unit="week" />);
  await act(async () => button("Later").click());
  await render(<TrendColumns points={data.trend.slice(0, 2)} unit="week" />);
  expect(host.querySelectorAll('button[aria-label*="calls"]')).toHaveLength(2);

  const rows = Array.from({ length: 12 }, (_, index) => ({
    key: String(index),
    label: `Fictional outcome ${index + 1}`,
    value: 12 - index,
  }));
  await render(<BarList rows={rows} label="Fictional outcomes" />);
  await act(async () => button("Next").click());
  await render(<BarList rows={rows.slice(0, 3)} label="Fictional outcomes" />);
  expect(
    host.querySelectorAll('ul[aria-label="Fictional outcomes"] li'),
  ).toHaveLength(3);

  await render(<SkillSplit skills={data.skills.slice(0, 2)} />);
  expect(
    host.querySelectorAll('ul[aria-label="Skills across the calls"] li'),
  ).toHaveLength(2);
});

// Owner bug #79: every skill at once, best first, with the answer on top.
it("shows all eight skills ranked, the strongest one and the one to coach next", async () => {
  const skill = (
    id: string,
    label: string,
    observed: number,
    attention: number,
  ) => ({
    id,
    label,
    strong: 0,
    observed,
    needsAttention: attention,
    unknown: 10 - observed - attention,
  });
  const skills = [
    skill("a", "Fictional rapport", 5, 1),
    skill("b", "Fictional discovery", 9, 0),
    skill("c", "Fictional closing", 3, 6),
    skill("d", "Fictional tone", 7, 1),
    skill("e", "Fictional impact", 6, 2),
    skill("f", "Fictional fit", 8, 1),
    skill("g", "Fictional pitch", 4, 3),
    skill("h", "Fictional objections", 2, 2),
  ];
  await render(<SkillSplit skills={skills} />);
  const names = Array.from(
    host.querySelectorAll('ul[aria-label="Skills across the calls"] li'),
    (row) => row.firstElementChild?.textContent,
  );
  expect(names).toEqual([
    "Fictional discovery",
    "Fictional fit",
    "Fictional tone",
    "Fictional impact",
    "Fictional rapport",
    "Fictional pitch",
    "Fictional closing",
    "Fictional objections",
  ]);
  expect(host.textContent).toContain(
    "StrongestFictional discovery90% observed",
  );
  expect(host.textContent).toContain(
    "Coach nextFictional closing6 calls needed work",
  );
  expect(button("Next skills")).toBeUndefined();
});
