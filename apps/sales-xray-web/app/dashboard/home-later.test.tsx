// @vitest-environment happy-dom
import { act, type AnchorHTMLAttributes, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

type Said = { tone: string; title: string; message?: string };
const said = vi.hoisted(() => {
  // Midday in India: near its midnight the test machine's day is another one.
  vi.setSystemTime(new Date("2026-12-16T06:30:00Z"));
  return [] as unknown[];
}) as Said[];
vi.mock("../notice-center", async (original) => ({
  ...(await original<typeof import("../notice-center")>()),
  notify: (notice: Said) => said.push(notice),
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...props
  }: AnchorHTMLAttributes<HTMLAnchorElement> & {
    href: string;
    children: ReactNode;
  }) => (
    <a {...props} href={href}>
      {children}
    </a>
  ),
}));

import { KEPT_MESSAGE } from "../leads/leads-client";
import {
  unsentWrites,
  resetWrites,
  setWriteIdentity,
} from "../sync/write-queue";
import type { HomeSide } from "./my-day-client";
import { tellQueueOverdue } from "./queue-overdue";

const homes = [
  ["Home", await import("./seller-home")],
  ["the Classic Home", await import("./classic/seller-home")],
] as const;

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// Fictional people and numbers throughout.
const NAME = "Neha Example";
const lead = {
  lead_id: "00000000-0000-4000-8000-000000000002",
  revision: 4,
  name: NAME,
  company: null,
  stage: "interested",
  stage_label: "Interested",
  source: "meta",
  source_label: "Meta Ads",
  why: "Interested",
  why_kind: "follow_up",
  next_action_at: new Date().toISOString(),
  next_action_note: null,
  missed_at: null,
  missed_calls: 0,
};
const own = {
  counts: { new: 1, open_leads: 1, follow_ups_today: 1 },
  next_lead: lead,
  upcoming: [lead],
  new_key: "new",
  open_key: "open_leads",
} as unknown as HomeSide;

let host: HTMLDivElement;
let root: Root;
/** What Sales XRay answers a move with; null: nothing gets through. */
let answer: (() => Response) | null;

beforeEach(() => {
  resetWrites();
  setWriteIdentity("person-1");
  said.length = 0;
  answer = null;
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async () => {
      if (!answer) throw new TypeError("Failed to fetch");
      return answer();
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  resetWrites();
  vi.unstubAllGlobals();
});

const press = (words: string) =>
  act(async () => {
    [...document.querySelectorAll<HTMLButtonElement>("button")]
      .filter((button) => button.textContent?.trim() === words)
      .at(-1)!
      .click();
    // The answer of the queue, over a few turns.
    for (let turn = 0; turn < 8; turn += 1)
      await new Promise((resolve) => setTimeout(resolve));
  });
/** Right-click on a row or the card: what a hold opens. */
const hold = (at: Element | null | undefined) =>
  act(async () => {
    at?.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
  });

it.each(homes)(
  "%s: a follow-up moved on a bad line is moved, and kept on this phone",
  async (_, home) => {
    await act(async () =>
      root.render(<home.UpcomingFollowUps side="inbound" own={own} />),
    );
    expect(host.textContent).toContain(NAME);
    await hold(host.querySelector("li"));
    await press("Tomorrow morning");
    expect(said).toHaveLength(1);
    expect(said[0].tone).toBe("info");
    expect(said[0].title).toMatch(/^Moved to Tomorrow, /);
    expect(said[0].message).toBe(KEPT_MESSAGE);
    // Off the list, as after a save, so nobody moves it twice.
    expect(host.textContent).not.toContain(NAME);
    expect(unsentWrites()).toHaveLength(1);
  },
);

it.each(homes)("%s: a follow-up's call button is round", async (_, home) => {
  await act(async () =>
    root.render(<home.UpcomingFollowUps side="inbound" own={own} />),
  );
  expect(host.querySelector('[aria-label^="Call "]')?.className).toMatch(
    /phone/,
  );
});

it.each(homes)(
  "%s: Today's list and the next lead say it the same way",
  async (_, home) => {
    await act(async () =>
      root.render(
        <home.TodaysList
          side="inbound"
          own={own}
          tasks={[]}
          failed={false}
          onDone={() => undefined}
          onRetry={() => undefined}
          onMoved={() => undefined}
        />,
      ),
    );
    expect(host.textContent).toContain(NAME);
    await hold(host.querySelector("li"));
    await press("Tomorrow morning");
    expect(said.map((notice) => notice.tone)).toEqual(["info"]);
    expect(host.textContent).not.toContain(NAME);
    await act(async () =>
      root.render(<home.NextCall side="inbound" own={own} />),
    );
    await hold(host.querySelector("section"));
    await press("Later");
    await press("Tomorrow morning");
    expect(said.map((notice) => notice.tone)).toEqual(["info", "info"]);
    expect(said[1].title).toMatch(/^Moved to Tomorrow, /);
  },
);

it.each(homes)(
  "%s: a move Sales XRay refuses stays on the list, not moved",
  async (_, home) => {
    answer = () => Response.json({ detail: "No." }, { status: 422 });
    await act(async () =>
      root.render(<home.UpcomingFollowUps side="inbound" own={own} />),
    );
    await hold(host.querySelector("li"));
    await press("Tomorrow morning");
    expect(said.map((notice) => [notice.tone, notice.title])).toEqual([
      ["error", "Not moved"],
    ]);
    expect(host.textContent).toContain(NAME);
    expect(unsentWrites()).toHaveLength(0);
  },
);

// 25 Dec 2026: a phone's Work queue is folded far down, so what is late there
// stands in the head of Today's list, with the queue's own number.
it("says on a phone what is late in the Work queue, beside See all", async () => {
  const [, home] = homes[0];
  const list = (
    <home.TodaysList
      side="inbound"
      own={own}
      tasks={[]}
      failed={false}
      onDone={() => undefined}
      onRetry={() => undefined}
      onMoved={() => undefined}
    />
  );
  const late = () =>
    host.querySelector('[data-sx-feature="home_today_late_open"]');
  vi.stubGlobal(
    "matchMedia",
    vi.fn().mockReturnValue({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  );
  try {
    await act(async () => root.render(list));
    expect(late()).toBeNull();
    await act(async () => tellQueueOverdue(11));
    expect(late()?.textContent).toBe("11 late");
    await act(async () => tellQueueOverdue(0));
    expect(late()).toBeNull();
  } finally {
    await act(async () => tellQueueOverdue(null));
    vi.unstubAllGlobals();
  }
});
