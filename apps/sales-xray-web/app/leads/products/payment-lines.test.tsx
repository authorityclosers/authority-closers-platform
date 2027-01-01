// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const phone = vi.hoisted(() => ({ iPhone: false }));
vi.mock("../../in-app-client", async (original) => ({
  ...(await original<typeof import("../../in-app-client")>()),
  useIPhoneApp: () => phone.iPhone,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => undefined }),
  usePathname: () => "/leads",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next/link", () => ({
  default: ({ children, ...props }: React.ComponentProps<"a">) => (
    <a {...props}>{children}</a>
  ),
}));

import { HomeActivity as ClassicHomeActivity } from "../../dashboard/classic/home-v2";
import { HomeActivity } from "../../dashboard/home-v2";
import { TeamActivity } from "../../dashboard/team-activity";
import { PersonWork } from "../../organisation/people/person-work";
import { History } from "../lead-sheet";
import type { ActivityItem, LeadEvent } from "../leads-client";
import { MyWork } from "../my-work";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const at = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000).toISOString();
const sale = (did: string) => ({ did, words: "Fictional Lamp", amount: 900 });
const events = [
  { kind: "edited", at: at(1), actor_name: "Kavya", sale: sale("link") },
  {
    kind: "stage",
    at: at(2),
    actor_name: null,
    v: 2,
    stage: "won",
    stage_label: "Won",
    from_label: "Interested",
    sale: sale("paid"),
  },
  { kind: "edited", at: at(3), actor_name: null, sale: sale("back") },
  { kind: "edited", at: at(4), actor_name: "Kavya", sale: sale("wants") },
] as unknown as LeadEvent[];
const items = events.map(
  (event, n): ActivityItem => ({
    event_id: `e${n}`,
    lead_id: `lead-${n}`,
    lead_name: "Asha Fictional",
    stage_label: "Won",
    event,
  }),
);
const week = { status: "ready" as const, more: false, items };

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ items, next_before: null, counts: {} })),
  );
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  phone.iPhone = false;
  vi.unstubAllGlobals();
});

const PAYMENT = /pay|paid|given back/i;

it.each([
  ["a lead's history", <History key="a" events={events} />],
  ["My work", <MyWork key="b" onOpen={() => undefined} />],
  ["Home", <HomeActivity key="c" week={week} />],
  ["the older Home", <ClassicHomeActivity key="d" week={week} />],
  ["the team's day", <TeamActivity key="e" saved={[]} />],
  ["a person's work", <PersonWork key="f" personId="p1" />],
])("the iPhone app says nothing of payments in %s", async (_where, what) => {
  const draw = async () => {
    await act(async () => root.render(what));
    await act(async () => new Promise((done) => setTimeout(done, 0)));
  };
  await draw();
  expect(host.textContent).toMatch(PAYMENT);
  act(() => root.unmount());
  root = createRoot(host);
  phone.iPhone = true;
  await draw();
  expect(host.textContent).not.toMatch(PAYMENT);
  // The stage still says that it moved, and what they want stays.
  expect(host.textContent).toContain("Won");
  expect(host.textContent).toContain("what they want");
});
