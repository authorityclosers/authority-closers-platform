import { act, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const router = { replace: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));

import { STEP_KEY } from "../shell/step-back";
import type { ChatThread } from "./chats-client";
import {
  InboxBar,
  inboxOf,
  NO_INBOX_FILTER,
  type InboxFilter,
} from "./inbox-phone";
import { ChatListSkeleton } from "./chats-skeleton";
import { noteChats } from "./none-yet";
import { WorkspaceAccessContext } from "../workspace-access";

const ASHA = "00000000-0000-4000-8000-000000000001";
const RAVI = "00000000-0000-4000-8000-000000000002";
const AT = "2026-12-18T05:00:00Z";

// Fictional people and numbers only.
const thread = (key: string, extra: Partial<ChatThread> = {}): ChatThread =>
  ({
    key,
    channel: "whatsapp",
    leadId: key,
    leadName: `Lead ${key}`,
    ownerId: ASHA,
    ownerName: "Asha Fictional",
    accountId: null,
    lastAt: AT,
    lastDirection: "out",
    lastStatus: "read",
    waiting: false,
    unread: 0,
    ...extra,
  }) as ChatThread;

const threads = [
  thread("a", { waiting: true, lastDirection: "in", unread: 2 }),
  thread("b", { lastStatus: "failed", channel: "instagram" }),
  thread("c", { ownerId: null, ownerName: null, leadName: "+91 00000 12345" }),
  thread("d", { ownerId: RAVI, ownerName: "Ravi Sample" }),
  // The team's own chat: no lead, so it never needs a seller.
  thread("e", {
    leadId: null,
    waId: "910000054321",
    leadName: "Meera Partner",
    ownerId: null,
    ownerName: null,
  }),
];
const keys = (list: ChatThread[]) => list.map((each) => each.key);

let root: Root;
let host: HTMLDivElement;
let now: InboxFilter;

const width = (px: number) =>
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("min-width: 900px") ? px >= 900 : px < 900,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  width(390);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function Inbox({
  manages,
  binned = false,
}: {
  manages: boolean;
  /** The last chat's lead is in the Bin. */
  binned?: boolean;
}) {
  const chats = threads.map((thread, at) =>
    at === threads.length - 1 ? { ...thread, binned } : thread,
  );
  const [filter, setFilter] = useState(NO_INBOX_FILTER);
  useEffect(() => {
    now = filter;
  });
  return (
    <InboxBar
      filter={filter}
      onChange={setFilter}
      threads={chats}
      views={inboxOf(chats, filter, {}).views}
      manages={manages}
    />
  );
}
const show = (manages = true) =>
  act(async () => root.render(<Inbox manages={manages} />));
const button = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (node) =>
      (node.getAttribute("aria-label") ?? node.textContent ?? "") === name,
  );
const view = (key: string) =>
  host.querySelector<HTMLButtonElement>(`[data-view="${key}"]`);

it("sorts the chats into what a seller works from", () => {
  const { views, shown } = inboxOf(threads, NO_INBOX_FILTER, {});
  expect(keys(shown)).toEqual(["a", "b", "c", "d", "e"]);
  expect(keys(views.reply)).toEqual(["a"]);
  expect(keys(views.failed)).toEqual(["b"]);
  expect(keys(views.no_seller)).toEqual(["c"]);
});

it("finds a chat by its name or its number, the team's number too", () => {
  const find = (search: string) =>
    keys(inboxOf(threads, { ...NO_INBOX_FILTER, search }, {}).shown);
  expect(find("  PARTNER ")).toEqual(["e"]);
  expect(find("123 45")).toEqual(["c"]);
  expect(find("54321")).toEqual(["e"]);
  // What was said last, and a number behind a name.
  expect(
    keys(
      inboxOf(
        [
          thread("x", { lastText: "Is parking free?" }),
          thread("y", { phone: "+91 00000 77788" }),
        ],
        { ...NO_INBOX_FILTER, search: "parking" },
        {},
      ).shown,
    ),
  ).toEqual(["x"]);
  expect(
    keys(
      inboxOf(
        [thread("y", { phone: "+91 00000 77788" })],
        { ...NO_INBOX_FILTER, search: "77788" },
        {},
      ).shown,
    ),
  ).toEqual(["y"]);
  // Two digits are too few to mean a number.
  expect(find("54")).toEqual([]);
});

it("keeps a chat of a lead in the Bin out of every view but its own", () => {
  const { views, shown } = inboxOf(
    [thread("a"), thread("z", { binned: true, waiting: true, unread: 3 })],
    NO_INBOX_FILTER,
    {},
  );
  expect(keys(shown)).toEqual(["a"]);
  expect(views.reply).toEqual([]);
  expect(views.unread).toEqual([]);
  expect(keys(views.bin)).toEqual(["z"]);
});

it("counts each view, and moves between them", async () => {
  await show();
  expect(view("all")!.textContent).toBe("5All");
  expect(view("reply")!.textContent).toBe("1Reply");
  expect(
    [...host.querySelectorAll("[data-view]")].map(
      (node) => (node as HTMLElement).dataset.view,
    ),
  ).toEqual(["all", "reply", "unread", "mine"]);
  // A view with nothing in it is its sign and name, never a bare 0.
  await act(async () =>
    root.render(
      <InboxBar
        filter={NO_INBOX_FILTER}
        onChange={() => undefined}
        threads={threads.slice(3)}
        views={inboxOf(threads.slice(3), NO_INBOX_FILTER, {}).views}
        manages
      />,
    ),
  );
  expect(view("reply")!.textContent).toBe("Reply");
  await show();
  await act(async () => view("reply")!.click());
  expect(now.view).toBe("reply");
  expect(view("reply")!.getAttribute("aria-pressed")).toBe("true");
});

it("shows a seller no No-seller view and no seller list", async () => {
  await show(false);
  expect(view("mine")).toBeNull();
  await act(async () => button("Filters")!.click());
  const only = document.querySelector('[aria-label="Show only"]')!;
  expect(only.textContent).toContain("Not sent");
  expect(only.textContent).not.toContain("No seller");
  expect(document.querySelector('[aria-label="Seller"]')).toBeNull();
  expect(document.querySelector('[aria-label="App"]')).not.toBeNull();
});

it("filters by app and by seller, and says how many are on", async () => {
  await show();
  await act(async () => button("Filters")!.click());
  const seller = [
    ...document.querySelectorAll<HTMLButtonElement>(
      '[aria-label="Seller"] button',
    ),
  ].find((node) => node.textContent!.includes("Ravi"))!;
  await act(async () => seller.click());
  expect(now.seller).toBe(RAVI);
  expect(keys(inboxOf(threads, now, {}).shown)).toEqual(["d"]);
  expect(button("Filters, 1 on")).toBeDefined();
});

it("counts the same chats for all sellers as on the page: none in the Bin", async () => {
  await act(async () => root.render(<Inbox manages binned />));
  await act(async () => button("Filters")!.click());
  const all = threads.length - 1;
  expect(view("all")!.textContent).toBe(`${all}All`);
  expect(
    document.querySelector('[aria-label="Seller"] button')!.textContent,
  ).toBe(`All sellers${all}`);
});

it("closes its search with nothing left filtered", async () => {
  await show();
  await act(async () => button("Find a chat")!.click());
  const field = host.querySelector<HTMLInputElement>('input[type="search"]')!;
  expect(document.activeElement).toBe(field);
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(field, "partner");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(now.search).toBe("partner");
  await act(async () => button("Close search")!.click());
  expect(now.search).toBe("");
});

it("keeps the search open on a computer, with nothing to close until it is used", async () => {
  width(1280);
  await show();
  const field = host.querySelector<HTMLInputElement>('input[type="search"]')!;
  expect(field).not.toBeNull();
  expect(button("Find a chat")).toBeUndefined();
  expect(button("Close search")).toBeUndefined();
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(field, "partner");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(now.search).toBe("partner");
  await act(async () => button("Close search")!.click());
  expect(now.search).toBe("");
});

it("goes back to the page of the app before it, and to Leads when there is none", async () => {
  const back = vi.spyOn(window.history, "back").mockImplementation(() => {});
  await show();
  // A step in the history that is not the app's own does not count.
  window.history.pushState(null, "", "/chats");
  await act(async () => button("Back")!.click());
  expect(back).not.toHaveBeenCalled();
  expect(router.replace).toHaveBeenCalledWith("/leads");
  router.replace.mockClear();
  window.history.replaceState({ [STEP_KEY]: 2 }, "");
  await act(async () => button("Back")!.click());
  expect(back).toHaveBeenCalledOnce();
  expect(router.replace).not.toHaveBeenCalled();
  back.mockRestore();
});

it("shows no row of zeros and no search before the first chat", async () => {
  await act(async () =>
    root.render(
      <InboxBar
        filter={NO_INBOX_FILTER}
        onChange={() => undefined}
        threads={[]}
        views={inboxOf([], NO_INBOX_FILTER, {}).views}
        manages
      />,
    ),
  );
  expect(host.querySelector('[aria-label="Show"]')).toBeNull();
  expect(host.querySelector('[aria-label="Find a chat"]')).toBeNull();
  expect(host.textContent).toBe("Chats");
});

it("draws the outline's views only where the last look found a chat", async () => {
  const outline = async (tenantId: string) => {
    await act(async () =>
      root.render(
        <WorkspaceAccessContext.Provider
          value={{
            status: "ready",
            authenticated: true,
            context: { personId: ASHA, sessionId: "s", tenantId },
            retry: () => undefined,
          }}
        >
          <ChatListSkeleton key={Math.random()} manages />
        </WorkspaceAccessContext.Provider>,
      ),
    );
    return host.querySelectorAll("small").length;
  };
  window.localStorage.clear();
  expect(await outline("one")).toBeGreaterThan(2);
  noteChats(`${ASHA}:one`, true);
  expect(await outline("one")).toBe(0);
  // Another company's outline is its own; and a first chat brings them back.
  expect(await outline("two")).toBeGreaterThan(2);
  noteChats(`${ASHA}:one`, false);
  expect(await outline("one")).toBeGreaterThan(2);
});
