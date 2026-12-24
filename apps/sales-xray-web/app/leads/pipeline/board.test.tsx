// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../../notice-center", () => ({ notify: () => undefined }));
vi.mock("../../telemetry", () => ({
  track: () => undefined,
  waitBand: () => "unknown",
}));

const may = vi.hoisted(() => ({ work: true }));
vi.mock("../../workspace-role", () => ({
  useCanHere: () => (capability: string) =>
    capability === "leads.work" ? may.work : true,
}));

import { fixtureBoard } from "../../review-fixture/lead-pipeline/lead-pipeline-data";
import { PipelineBoard, moveCard } from "./board";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(JSON.stringify(fixtureBoard()), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    ),
  );
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function draw() {
  await act(async () => {
    root.render(
      <PipelineBoard
        filters={{ pipeline: "main" }}
        canManage
        onOpen={() => {}}
      />,
    );
  });
}

it("shows all nine stages, grouped, with each lead in one column", async () => {
  await draw();
  const columns = Array.from(container.querySelectorAll("section[data-step]"));
  expect(columns.map((column) => column.getAttribute("data-step"))).toEqual([
    "new",
    "not_connected",
    "interested",
    "discussion_incomplete",
    "meeting_scheduled",
    "demo_completed",
    "won",
    "lost",
    "junk",
  ]);
  const names = Array.from(
    container.querySelectorAll("li button[aria-label^='Open ']"),
  ).map((button) => button.getAttribute("aria-label"));
  expect(new Set(names).size).toBe(names.length);
  // Names with capitals; one line of where from and when; late and no next
  // step marked. No phone number on a card (owner, 24 Oct 2026: less clutter).
  expect(container.textContent).toContain("Asha Fictional");
  expect(container.textContent).toContain("Meta lead form");
  expect(container.textContent).not.toContain("••4301");
  expect(container.textContent).toContain("No next step");
  expect(container.textContent).not.toMatch(/₹|price list/i);
});

it("a card's Move opens the stage sheet with only that stage's moves", async () => {
  await draw();
  await act(async () => {
    container
      .querySelector<HTMLButtonElement>(
        "button[aria-label='Move Asha Fictional']",
      )
      ?.click();
  });
  const text = document.body.textContent ?? "";
  expect(text).toContain("Move Asha Fictional to…");
  expect(text).toContain("Meeting / Demo Scheduled");
  expect(document.querySelectorAll("dialog section li button").length).toBe(6);
});

it("a moved card leaves its column for the other, counts kept", () => {
  const board = fixtureBoard();
  const lead = board.groups[0].columns[0].cards[0];
  const after = moveCard(board, lead, "new", "not_connected");
  const columns = after.groups.flatMap((group) => group.columns);
  const before = board.groups.flatMap((group) => group.columns);
  expect(columns[0].cards.map((card) => card.lead_id)).not.toContain(
    lead.lead_id,
  );
  expect(columns[1].cards[0].lead_id).toBe(lead.lead_id);
  expect(columns[0].count).toBe(before[0].count - 1);
  expect(columns[1].count).toBe(before[1].count + 1);
  expect(after.groups[0].count).toBe(board.groups[0].count);
});

it("calls in one tap from an open card; closed cards have no Call", async () => {
  const called = vi.fn();
  await act(async () => {
    root.render(
      <PipelineBoard
        filters={{ pipeline: "main" }}
        canManage
        onOpen={() => {}}
        onCall={called}
      />,
    );
  });
  const call = container.querySelector<HTMLButtonElement>(
    "button[aria-label='Call Asha Fictional']",
  )!;
  await act(async () => call.click());
  expect(called).toHaveBeenCalledWith(
    expect.stringMatching(/^00000000-0000-4000-9000-/),
  );
  // Closed leads have no Call on the board.
  const won = container.querySelector("section[data-step='won']")!;
  expect(won.querySelector("button[aria-label^='Call ']")).toBeNull();
});

it("shows no Call to someone who works no leads: it only opened the lead", async () => {
  may.work = false;
  try {
    await act(async () => {
      root.render(
        <PipelineBoard
          filters={{ pipeline: "main" }}
          canManage={false}
          onOpen={() => {}}
          onCall={() => undefined}
        />,
      );
    });
    expect(
      container.querySelector("button[aria-label='Open Asha Fictional']"),
    ).toBeTruthy();
    expect(container.querySelector("button[aria-label^='Call ']")).toBeNull();
  } finally {
    may.work = true;
  }
});

// A first read that fails: ghosts swept for ever under "The board will appear
// here." and the only Retry was in a corner card that leaves by itself.
it("says the board didn't load, with its own Try again", async () => {
  const good = vi.mocked(fetch).getMockImplementation();
  vi.mocked(fetch).mockImplementation(
    async () => new Response("{}", { status: 503 }),
  );
  await draw();
  const card = container.querySelector("[data-didnt-load]");
  expect(card?.textContent).toContain("The board didn't load");
  expect(container.querySelector("[data-loading]")).toBeNull();
  vi.mocked(fetch).mockImplementation(good!);
  await act(async () => {
    [...container.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent?.includes("Try again"))
      ?.click();
  });
  expect(container.querySelector("[data-didnt-load]")).toBeNull();
  expect(container.querySelectorAll("section[data-step]").length).toBe(9);
});

// The phone's stage tabs: a stage with late leads has its number in red (it
// was a red dot beside the number), and its words say how many.
it("says late in the tab's own number, never with a dot", async () => {
  const late = fixtureBoard();
  late.groups[0].columns[0].overdue = 2;
  late.groups[0].columns[1].overdue = 0;
  vi.mocked(fetch).mockImplementation(
    async () => new Response(JSON.stringify(late), { status: 200 }),
  );
  await draw();
  const [first, second] = container.querySelectorAll(
    "nav[aria-label='Stages'] button",
  );
  const stage = late.groups[0].columns[0];
  expect(first.getAttribute("aria-label")).toBe(
    `${stage.label}, ${stage.count}, 2 late`,
  );
  expect(first.querySelector("[data-late]")?.textContent).toBe(
    String(stage.count),
  );
  expect(first.children.length).toBe(2);
  expect(second.querySelector("[data-late]")).toBeNull();
  expect(second.getAttribute("aria-label")).not.toContain("late");
});

// Under the tabs the column said the stage's name and number a second time.
it("leaves the name and the number to the tab on a phone", () => {
  const css = readFileSync(
    join(process.cwd(), "app/leads/pipeline/pipeline.module.css"),
    "utf8",
  );
  expect(css).toMatch(
    /@media \(max-width: 899\.98px\) \{\s*\.columnHead h3,\s*\.headCount,\s*\.columnHead:not\(:has\(\.flag\)\) \{\s*display: none;/,
  );
});

// On a phone the pressed tab is the only place that names the column under it.
it("has a phone's filter at the end of the stages' row, not in a row of its own", async () => {
  await act(async () => {
    root.render(
      <PipelineBoard
        filters={{ pipeline: "main" }}
        canManage
        onOpen={() => {}}
        tools={<button type="button">Filter leads</button>}
      />,
    );
  });
  const stages = container.querySelector('nav[aria-label="Stages"]')!;
  expect(stages.nextElementSibling?.textContent).toBe("Filter leads");
  expect(stages.parentElement!.children).toHaveLength(2);
  // From 900 px the stages' tabs go; the row stays while it has the filter.
  const css = readFileSync(
    join(process.cwd(), "app/leads/pipeline/pipeline.module.css"),
    "utf8",
  );
  const wide = css.slice(css.indexOf("@media (min-width: 900px)"));
  expect(wide).toMatch(
    /\.strip,\s*\.stripRow:not\(:has\(> button\)\) \{\s*display: none;/,
  );
  expect(css).not.toMatch(/\.stripRow \{\s*display: none;/);
});

it("keeps the pressed stage's tab in full view after a swipe", async () => {
  let swiped: (entries: unknown[]) => void = () => undefined;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: (entries: unknown[]) => void) {
        swiped = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  const strip = () =>
    container.querySelector<HTMLElement>("nav[aria-label='Stages']")!;
  const tabs = () => Array.from(strip().querySelectorAll("button"));
  // A 360 px strip of tabs 130 px wide, 10 px apart.
  const rects = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: HTMLElement) {
      const at = tabs().indexOf(this as HTMLButtonElement);
      if (at < 0) return new DOMRect(0, 0, this === strip() ? 360 : 0, 44);
      return new DOMRect(at * 140 - strip().scrollLeft, 0, 130, 44);
    });
  const moved = vi
    .spyOn(HTMLElement.prototype, "scrollTo")
    .mockImplementation(function (this: HTMLElement, options?: unknown) {
      this.scrollLeft = (options as ScrollToOptions).left ?? 0;
    });
  await draw();
  const land = (step: string) =>
    act(async () =>
      swiped([
        {
          isIntersecting: true,
          intersectionRatio: 0.95,
          target: container.querySelector(`section[data-step='${step}']`),
        },
      ]),
    );
  const shown = () => {
    const tab = strip().querySelector<HTMLElement>("[aria-pressed='true']")!;
    const { left, right } = tab.getBoundingClientRect();
    return [tab.textContent, left >= 0 && right <= 360];
  };
  // The first two stand in full: nothing moves.
  await land("not_connected");
  expect(shown()[1]).toBe(true);
  expect(moved).not.toHaveBeenCalled();
  for (const step of ["interested", "discussion_incomplete", "lost", "new"]) {
    await land(step);
    expect([step, ...shown().slice(1)]).toEqual([step, true]);
  }
  // A tapped stage: the ones passed on the way press no tab.
  await act(async () => tabs()[6].click());
  await land("interested");
  expect(shown()).toEqual([tabs()[6].textContent, true]);
  await land("won");
  await land("demo_completed");
  expect(shown()).toEqual([tabs()[5].textContent, true]);
  rects.mockRestore();
  moved.mockRestore();
});
