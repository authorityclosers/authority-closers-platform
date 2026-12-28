import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { resetBackCloseForTests } from "../ui/back-close";
import {
  ago,
  groupNotifications,
  initials,
  lookOf,
  stamp,
  UpdatesBell,
  openNotification,
} from "./updates-bell";
import type { UpdateNotification } from "./updates-client";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
const release: UpdateNotification = {
  id: "fictional-release",
  kind: "updates",
  title: "6 new updates",
  href: null,
  urgent: false,
  created_at: "2026-10-09T00:00:00Z",
  read: false,
  count: 6,
};
const event: UpdateNotification = {
  ...release,
  id: "fictional-event",
  kind: "report_ready",
  title: "Fictional report ready",
  href: "/analysis/calls",
  body: "Your report is ready",
  urgent: true,
  created_at: "2026-10-10T00:00:00Z",
};
const trigger = () =>
  host.querySelector<HTMLButtonElement>('[aria-label="Notifications"]')!;
const sheet = () => document.querySelector<HTMLDialogElement>("dialog[open]")!;
const rows = () =>
  Array.from(sheet().querySelectorAll<HTMLButtonElement>("li > button"));

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  resetBackCloseForTests();
});

it("words times as people say them", () => {
  const now = Date.parse("2026-10-25T10:00:00Z");
  expect(ago("2026-10-25T09:59:40Z", now)).toBe("Just now");
  expect(ago("2026-10-25T09:48:00Z", now)).toBe("12 min ago");
  expect(ago("2026-10-25T07:00:00Z", now)).toBe("3 h ago");
  expect(ago("2026-10-24T06:00:00Z", now)).toBe("Yesterday");
  expect(ago("2026-10-12T06:00:00Z", now)).toBe("12 Oct");
});

// sx-redesign board pick A (owner, 21 Nov 2026): Today, Yesterday and
// Earlier, one card each, newest first.
it("groups today's lines first, then yesterday's, then earlier ones, newest first", () => {
  const now = Date.parse("2026-10-10T08:00:00Z");
  const earlyToday = {
    ...release,
    id: "early-today",
    read: true,
    created_at: "2026-10-10T01:00:00Z",
  };
  const groups = groupNotifications([release, earlyToday, event], now);
  expect(groups.map((group) => group.title)).toEqual(["Today", "Yesterday"]);
  expect(groups[0].items.map((entry) => entry.id)).toEqual([
    "early-today",
    "fictional-event",
  ]);
  expect(groups[1].items.map((entry) => entry.id)).toEqual([
    "fictional-release",
  ]);
  expect(
    groupNotifications([release], now).map((group) => group.title),
  ).toEqual(["Yesterday"]);
  const older = { ...release, id: "older", created_at: "2026-10-01T06:00:00Z" };
  expect(
    groupNotifications([older, release], now).map((group) => group.title),
  ).toEqual(["Yesterday", "Earlier"]);
});

it("shows the clock for today and yesterday, the date before that", () => {
  const now = Date.parse("2026-10-10T08:00:00Z");
  expect(stamp("2026-10-01T06:00:00Z", now)).toBe("1 Oct");
  expect(stamp(new Date(now - 60_000).toISOString(), now)).toMatch(
    /^\d{1,2}:\d{2} (am|pm)$/,
  );
});

it("shows a lead's chip, name and where it came from, unread, and names the tap", async () => {
  expect(initials("Sameer Sheikh")).toBe("SS");
  expect(initials("Asha")).toBe("A");
  expect(initials("Ravi Kumar Rao")).toBe("RR");
  expect(initials("+91 98")).toBe("");
  const lead: UpdateNotification = {
    ...release,
    id: "fictional-lead",
    kind: "lead_assigned",
    title: "Sameer Sheikh is your lead now",
    body: "New from Meta Ads. Picked for you.",
    href: "/leads?lead=1",
    created_at: new Date().toISOString(),
  };
  await act(async () =>
    root.render(
      <UpdatesBell
        notifications={[lead]}
        unreadCount={1}
        status="ready"
        openNews={vi.fn()}
        openEvent={vi.fn(async () => {})}
      />,
    ),
  );
  await act(async () => trigger().click());
  const [row] = rows();
  expect(row.querySelector("span[aria-hidden] svg")).not.toBeNull();
  expect(row.querySelector("strong")?.textContent).toBe("Sameer Sheikh");
  expect(row.textContent).toContain("Your lead");
  expect(row.querySelector("small")?.textContent).toBe("Meta Ads");
  expect(row.querySelector("time")).not.toBeNull();
  expect(row.textContent).toContain("Unread");
  expect(row.textContent).toContain("Open lead");
  expect(row.dataset.sxFeature).toBe("notice_row_opened");
  expect(sheet().querySelector("h3")?.textContent).toBe("Today");
});

// v1.96 device polish: a lead from a file read just "File".
it("says a file's lead came from a file upload, in words", async () => {
  const lead: UpdateNotification = {
    ...release,
    id: "fictional-file-lead",
    kind: "lead_new",
    title: "Asha Fictional",
    body: "File · Pune",
    href: "/leads?lead=2",
    created_at: new Date().toISOString(),
  };
  await act(async () =>
    root.render(
      <UpdatesBell
        notifications={[lead]}
        unreadCount={1}
        status="ready"
        openNews={vi.fn()}
        openEvent={vi.fn(async () => {})}
      />,
    ),
  );
  await act(async () => trigger().click());
  expect(rows()[0].querySelector("small")?.textContent).toBe(
    "From a file upload",
  );
});

it("uses the API count, opens release notes and gives focus back on close", async () => {
  const openNews = vi.fn();
  await act(async () =>
    root.render(
      <UpdatesBell
        notifications={[release]}
        unreadCount={6}
        status="ready"
        openNews={openNews}
        openEvent={async () => {}}
      />,
    ),
  );
  expect(trigger().textContent).toBe("6");
  await act(async () => trigger().click());
  expect(trigger().getAttribute("aria-expanded")).toBe("true");
  expect(rows()[0].textContent).toContain("What's new");
  await act(async () => rows()[0].click());
  expect(openNews).toHaveBeenCalledTimes(1);
  expect(trigger().getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(trigger());
});

it("keeps unsafe entries visible with navigation disabled, and safe events use the callback", async () => {
  const openEvent = vi.fn().mockResolvedValue(undefined);
  await act(async () =>
    root.render(
      <UpdatesBell
        notifications={[
          {
            ...event,
            href: "//external.test",
            id: "unsafe",
            created_at: "2026-10-11T00:00:00Z",
          },
          event,
        ]}
        unreadCount={2}
        status="ready"
        openNews={() => {}}
        openEvent={openEvent}
      />,
    ),
  );
  await act(async () => trigger().click());
  const [unsafe, safe] = rows();
  expect(unsafe.disabled).toBe(true);
  expect(unsafe.textContent).toContain("Fictional report ready");
  expect(safe.textContent).toContain("Open report");
  await act(async () => safe.click());
  expect(openEvent).toHaveBeenCalledWith(event);
});

it("opens a notification's page at once, without waiting for the server", async () => {
  const open = vi.fn();
  const slow = vi.fn(() => new Promise<void>(() => undefined));
  openNotification(event, open, slow);
  expect(open).toHaveBeenCalledExactlyOnceWith(event.href);
  expect(slow).toHaveBeenCalledExactlyOnceWith([event.id]);
  // Offline: the page still opens, and the line stays unread.
  const lost = vi.fn().mockRejectedValue(new Error("offline"));
  openNotification(event, open, lost);
  await Promise.resolve();
  expect(open).toHaveBeenCalledTimes(2);
  // Read already: nothing to tell. Another site's address opens nothing.
  openNotification({ ...event, read: true }, open, slow);
  expect(slow).toHaveBeenCalledTimes(1);
  openNotification({ ...event, href: "//external.test" }, open, slow);
  expect(open).toHaveBeenCalledTimes(3);
  expect(slow).toHaveBeenCalledTimes(1);
});

it("shows acknowledgement failures without closing the list", async () => {
  await act(async () =>
    root.render(
      <UpdatesBell
        notifications={[event]}
        unreadCount={1}
        status="ready"
        openNews={() => {}}
        openEvent={async () => {
          throw new Error("offline");
        }}
      />,
    ),
  );
  await act(async () => trigger().click());
  await act(async () => rows()[0].click());
  expect(sheet().querySelector('[role="alert"]')?.textContent).toContain(
    "Try again",
  );
  expect(trigger().getAttribute("aria-expanded")).toBe("true");
});

it("reads a release line as it opens What's new, and never a read one again", async () => {
  const markRead = vi.fn().mockResolvedValue(undefined);
  const openNews = vi.fn();
  const render = (notifications: UpdateNotification[]) =>
    act(async () =>
      root.render(
        <UpdatesBell
          notifications={notifications}
          unreadCount={1}
          status="ready"
          openNews={openNews}
          openEvent={async () => {}}
          markRead={markRead}
        />,
      ),
    );
  await render([release]);
  await act(async () => trigger().click());
  await act(async () => rows()[0].click());
  expect(markRead).toHaveBeenCalledWith(["fictional-release"]);
  expect(openNews).toHaveBeenCalledTimes(1);
  await render([{ ...release, title: "6 updates", read: true }]);
  await act(async () => trigger().click());
  expect(rows()[0].textContent).not.toContain("Unread");
  await act(async () => rows()[0].click());
  expect(markRead).toHaveBeenCalledTimes(1);
  expect(openNews).toHaveBeenCalledTimes(2);
});

it("marks every unread line read in one tap", async () => {
  const markRead = vi.fn().mockResolvedValue(undefined);
  await act(async () =>
    root.render(
      <UpdatesBell
        notifications={[release, event, { ...release, id: "old", read: true }]}
        unreadCount={2}
        status="ready"
        openNews={() => {}}
        openEvent={async () => {}}
        markRead={markRead}
      />,
    ),
  );
  await act(async () => trigger().click());
  expect(sheet().textContent).toContain("2 unread");
  const all = Array.from(sheet().querySelectorAll("button")).find(
    (button) => button.textContent === "Mark all read",
  )!;
  await act(async () => all.click());
  expect(markRead).toHaveBeenCalledWith([
    "fictional-release",
    "fictional-event",
  ]);
});

it("reads the list again from Try again when it didn't load", async () => {
  let done = () => {};
  const retry = vi.fn(() => new Promise<void>((resolve) => (done = resolve)));
  await act(async () =>
    root.render(
      <UpdatesBell
        notifications={[]}
        unreadCount={0}
        status="error"
        openNews={() => {}}
        openEvent={async () => {}}
        retry={retry}
      />,
    ),
  );
  await act(async () => trigger().click());
  const again = () =>
    Array.from(sheet().querySelectorAll("button")).find(
      (button) => button.textContent === "Try again",
    )!;
  await act(async () => again().click());
  expect(retry).toHaveBeenCalledTimes(1);
  // One read at a time; free again once it is answered.
  expect(again().disabled).toBe(true);
  await act(async () => done());
  expect(again().disabled).toBe(false);
});

it.each([
  ["loading", "Loading notifications"],
  ["error", "Notifications didn't load"],
  ["ready", "You're up to date"],
] as const)("renders %s state", async (status, text) => {
  await act(async () =>
    root.render(
      <UpdatesBell
        notifications={[]}
        unreadCount={0}
        status={status}
        openNews={() => {}}
        openEvent={async () => {}}
      />,
    ),
  );
  await act(async () => trigger().click());
  expect(sheet().textContent).toContain(text);
  expect(trigger().textContent).toBe("");
});

// Dipak's ask, 18 Dec 2026: who answered how many, then which parts.
it("shows a Founders Brain line whole, under Other, and opens the answers", async () => {
  const brain: UpdateNotification = {
    ...event,
    id: "fictional-brain",
    kind: "founders_brain",
    title: "Founders Brain updated",
    body: "Dipak answered 3 questions\nExplain the price · Discounts and objections",
    href: "/ask-dipak?view=brain",
    urgent: false,
  };
  const openEvent = vi.fn().mockResolvedValue(undefined);
  await act(async () =>
    root.render(
      <UpdatesBell
        notifications={[event, brain]}
        unreadCount={2}
        status="ready"
        openNews={vi.fn()}
        openEvent={openEvent}
      />,
    ),
  );
  await act(async () => trigger().click());
  const row = rows().find((item) => item.dataset.tone === "brain")!;
  expect(row.querySelector("strong")?.textContent).toBe(
    "Founders Brain updated",
  );
  expect(row.querySelector("small")?.textContent).toBe(brain.body);
  const other = [...sheet().querySelectorAll("button")].find(
    (item) => item.textContent === "Other",
  )!;
  await act(async () => other.click());
  expect(rows().map((item) => item.dataset.tone)).toEqual(["brain"]);
  await act(async () => rows()[0].click());
  expect(openEvent).toHaveBeenCalledExactlyOnceWith(brain);
});

it("shows a task somebody gave you, and opens Tasks", async () => {
  const given: UpdateNotification = {
    ...event,
    id: "fictional-task",
    kind: "task_given",
    title: "Asha Menon gave you a task",
    body: "Practise the opening\nThu 24 Dec, 10:30 AM",
    href: "/leads?tab=tasks",
    urgent: true,
  };
  const openEvent = vi.fn().mockResolvedValue(undefined);
  await act(async () =>
    root.render(
      <UpdatesBell
        notifications={[given]}
        unreadCount={1}
        status="ready"
        openNews={vi.fn()}
        openEvent={openEvent}
      />,
    ),
  );
  await act(async () => trigger().click());
  expect(rows()[0].textContent).toContain("Asha Menon gave you a task");
  expect(rows()[0].querySelector("small")?.textContent).toBe(given.body);
  await act(async () => rows()[0].click());
  expect(openEvent).toHaveBeenCalledExactlyOnceWith(given);
});

it("shows a chat AI left to a person, and opens that lead", async () => {
  const left: UpdateNotification = {
    ...event,
    id: "fictional-chat",
    kind: "ai_reply",
    title: "Asha Menon needs you",
    body: "They asked for a person.",
    href: "/leads?lead=fictional",
    urgent: true,
  };
  const openEvent = vi.fn().mockResolvedValue(undefined);
  await act(async () =>
    root.render(
      <UpdatesBell
        notifications={[left]}
        unreadCount={1}
        status="ready"
        openNews={vi.fn()}
        openEvent={openEvent}
      />,
    ),
  );
  await act(async () => trigger().click());
  expect(rows()[0].textContent).toContain("Asha Menon needs you");
  expect(rows()[0].querySelector("small")?.textContent).toBe(left.body);
  await act(async () => rows()[0].click());
  expect(openEvent).toHaveBeenCalledExactlyOnceWith(left);
});

it("shows WhatsApp's answer about a message, and opens the messages", async () => {
  const answer: UpdateNotification = {
    ...event,
    id: "fictional-template",
    kind: "whatsapp_template",
    title: "WhatsApp approved “Welcome”",
    body: "It is ready to send.",
    href: "/settings/apps/whatsapp/templates",
    urgent: false,
  };
  const openEvent = vi.fn().mockResolvedValue(undefined);
  await act(async () =>
    root.render(
      <UpdatesBell
        notifications={[answer]}
        unreadCount={1}
        status="ready"
        openNews={vi.fn()}
        openEvent={openEvent}
      />,
    ),
  );
  await act(async () => trigger().click());
  expect(rows()[0].textContent).toContain("WhatsApp approved “Welcome”");
  await act(async () => rows()[0].click());
  expect(openEvent).toHaveBeenCalledExactlyOnceWith(answer);
});

it("a question of the team is there to answer, the founder's answer to read", () => {
  const brain = { kind: "founders_brain" } as const;
  expect(
    lookOf({ ...brain, href: "/ask-dipak?view=brain&ask=asks" }).button,
  ).toBe("Answer");
  expect(lookOf({ ...brain, href: "/ask-dipak?view=brain" }).button).not.toBe(
    "Answer",
  );
});

it("shows a payment with who paid and what for, among the leads", async () => {
  const paid: UpdateNotification = {
    ...event,
    id: "fictional-payment",
    kind: "payment",
    title: "₹1,500 received",
    body: "Fictional Esha · Two lamps",
    href: "/leads#lead=0d5f3c1e-1111-4222-8333-444455556666&paid=1",
    urgent: true,
  };
  const openEvent = vi.fn().mockResolvedValue(undefined);
  await act(async () =>
    root.render(
      <UpdatesBell
        notifications={[paid]}
        unreadCount={1}
        status="ready"
        openNews={vi.fn()}
        openEvent={openEvent}
      />,
    ),
  );
  await act(async () => trigger().click());
  const said = rows()[0].textContent;
  for (const words of ["Payment", "₹1,500 received", "Fictional Esha · Two"])
    expect(said).toContain(words);
  await act(async () => rows()[0].click());
  expect(openEvent).toHaveBeenCalledExactlyOnceWith(paid);
});
