// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { parseInsights } from "./insights-data";
import { OutcomeStory } from "./insights-outcomes";
(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const body = {
  totals: { calls: 100, next_step: 75, won: 10 },
  previous: { won: 8 },
  pending: 3,
  outcomes: [
    { outcome: "won", calls: 10 },
    { outcome: "booked", calls: 25 },
    { outcome: "follow_up", calls: 40 },
    { outcome: "lost", calls: 25 },
    { outcome: "deferred", calls: 0 },
    { outcome: "disqualified", calls: 0 },
    { outcome: "unclear", calls: 0 },
  ],
};
it("reconciles nested counts and draws seven exact, directly labelled outcomes on one scale", () => {
  act(() =>
    root.render(
      <OutcomeStory
        data={parseInsights(body)}
        onCalls={() => {}}
        range="90d"
      />,
    ),
  );
  // One sentence says the wins and how they moved, in the period's own words.
  expect(host.querySelector("h2")?.textContent).toBe(
    "10 calls won, 2 more than the 90 days before",
  );
  // What the ring says is not drawn a second time.
  expect(host.querySelector('[aria-label="Counted call funnel"]')).toBeNull();
  expect(
    host
      .querySelector('[aria-label="Next steps and outcomes"] button')
      ?.getAttribute("aria-label"),
  ).toContain("75 of 100 analysed calls agreed a next step");
  const rows = host.querySelectorAll('[aria-label="Calls by outcome"] button');
  expect(rows).toHaveLength(7);
  // Owner bug #78: a storage-style strip and a legend, grouped by next step.
  expect(rows[0].textContent).toBe("Follow-up set4040%");
  expect(
    host.querySelector<HTMLElement>('[role="img"] [data-outcome="follow_up"]')
      ?.style.flexGrow,
  ).toBe("40");
  expect(
    host.querySelector('[role="img"] [data-outcome="unclear"]'),
  ).toBeNull();
  expect(host.textContent).toContain(
    "Follow-up set was the most common ending",
  );
  expect(host.textContent).toContain("Agreed a next step75");
  expect(host.textContent).toContain("Other endings25");
  expect(host.textContent).toContain("3 calls pending");
  expect(rows[6].textContent).toBe("No clear next step00%");
});
it("keeps missing fields as dashes rather than creating zero outcomes or shares", () => {
  act(() =>
    root.render(
      <OutcomeStory
        data={parseInsights({
          totals: { calls: 10 },
          outcomes: [{ outcome: "lost", calls: 0 }],
        })}
        onCalls={() => {}}
      />,
    ),
  );
  expect(host.textContent).toContain("Next-step share unavailable");
  expect(host.textContent).toContain("Lost00%");
  expect(host.textContent).toContain("How every call ended");
  expect(host.textContent).toContain("Won—");
});
it("opens the exact outcome, and treats a real zero as zero", () => {
  const onCalls = vi.fn();
  act(() =>
    root.render(<OutcomeStory data={parseInsights(body)} onCalls={onCalls} />),
  );
  act(() =>
    host
      .querySelectorAll<HTMLButtonElement>(
        '[aria-label="Calls by outcome"] button',
      )[6]
      .click(),
  );
  expect(onCalls).toHaveBeenCalledWith("unclear");
  act(() =>
    root.render(
      <OutcomeStory
        data={parseInsights({ totals: { calls: 0, next_step: 0, won: 0 } })}
        onCalls={onCalls}
      />,
    ),
  );
  // Below five calls the ring's card claims nothing.
  expect(
    host.querySelector('[aria-label="Next steps and outcomes"]')?.textContent,
  ).toContain("Needs 5 more calls");
});

// Dipak's walk, ph1-22 (1 Nov 2026): one analysed call claimed "Wins held
// steady" and 100%, and a Won deal on the Lead Desk was nowhere.
it("makes no claims below five analysed calls, and counts wins from Won leads", () => {
  const one = {
    ...body,
    totals: { calls: 1, next_step: 1, won: 1 },
    previous: { won: 1 },
    outcomes: [{ outcome: "won", calls: 1 }],
  };
  act(() =>
    root.render(
      <OutcomeStory
        data={parseInsights(one)}
        onCalls={() => {}}
        wins={{ deals: 1, amount: 250_000 }}
      />,
    ),
  );
  expect(host.textContent).toContain("Needs 4 more calls");
  expect(host.textContent).not.toContain("calls won");
  expect(host.textContent).not.toContain("100%");
  expect(host.textContent).toContain("₹2.5 L from 1 lead this month");
});

// Competitor teardown 14 (1 Nov 2026): no insight from one seller's calls, and
// each says what it rests on, opening those calls.
it("needs two sellers, unless one person is picked, and says what each insight rests on", () => {
  const onCalls = vi.fn();
  const solo = { ...body, totals: { ...body.totals, people: 1 } };
  act(() =>
    root.render(<OutcomeStory data={parseInsights(solo)} onCalls={onCalls} />),
  );
  expect(host.textContent).toContain("Needs calls from 1 more seller");
  expect(host.textContent).not.toContain("calls won");
  expect(host.textContent).not.toContain("40%");
  act(() =>
    root.render(
      <OutcomeStory data={parseInsights(solo)} onCalls={onCalls} onePerson />,
    ),
  );
  expect(host.textContent).toContain("10 calls won, 2 more than");
  const team = { ...body, totals: { ...body.totals, people: 3 } };
  act(() =>
    root.render(<OutcomeStory data={parseInsights(team)} onCalls={onCalls} />),
  );
  const lines = [...host.querySelectorAll("button")].filter(
    (button) => button.textContent === "Based on 100 calls · 3 sellers",
  );
  // Said once, on the first card: the page rests on the same calls.
  expect(lines).toHaveLength(1);
  onCalls.mockClear();
  act(() => lines[0].click());
  expect(onCalls).toHaveBeenCalledTimes(1);
  expect(onCalls.mock.calls[0][0]).toBeUndefined();
});
