import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  clockTime,
  dayLabel,
  listTime,
  NO_FILTER,
  type ChatThread,
} from "./chats-client";
import { FIRST_ROWS, ThreadFilters, ThreadList } from "./thread-list";

vi.mock("next/link", () => ({
  default: ({
    href,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a {...props} href={href} />
  ),
}));

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const now = new Date(2026, 9, 24, 15, 30);
const thread = (index: number): ChatThread => ({
  key: `messenger:${String(index).padStart(8, "0")}-1111-4111-8111-111111111111`,
  channel: "messenger",
  leadId: `${String(index).padStart(8, "0")}-1111-4111-8111-111111111111`,
  leadName: `Fictional Lead ${index + 1}`,
  lastText: "Is the 2 BHK still free?",
  lastAt: new Date(now.getTime() - index * 3_600_000).toISOString(),
  waiting: false,
  windowOpen: true,
});

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("paints the first rows with the screen and more as the list nears its end", async () => {
  const watched: Array<(entries: { isIntersecting: boolean }[]) => void> = [];
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        watched.push(callback);
      }
      observe() {}
      disconnect() {}
    },
  );
  const threads = Array.from({ length: 150 }, (_, index) => thread(index));
  const list = (
    <ThreadList
      threads={threads}
      filter={NO_FILTER}
      me={null}
      marks={{}}
      sla={null}
      activeKey={null}
      showOwner={false}
      now={now}
      onOpen={() => undefined}
      onClear={() => undefined}
    />
  );
  await act(async () => root.render(list));
  const rows = () => host.querySelectorAll("li:not([aria-hidden])").length;
  expect(rows()).toBe(FIRST_ROWS);
  // Nothing more joins until the end comes near.
  await act(async () => await new Promise((done) => setTimeout(done, 50)));
  expect(rows()).toBe(FIRST_ROWS);
  for (let step = 0; step < 3; step++)
    await act(async () => watched.at(-1)?.([{ isIntersecting: true }]));
  expect(rows()).toBe(150);
  expect(host.querySelector("li[aria-hidden]")).toBeNull();
  expect(host.querySelector("li:last-child strong")?.textContent).toBe(
    "Fictional Lead 150",
  );
  vi.unstubAllGlobals();
});

it("says once on a phone how long they have waited, where the clock stands; a computer shows both", async () => {
  const wide = (phone: boolean) =>
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("max-width: 899.98px") && phone,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
  const list = (
    <ThreadList
      threads={[{ ...thread(2), waiting: true, unread: 2 }, thread(1)]}
      filter={NO_FILTER}
      me={null}
      marks={{}}
      sla={null}
      activeKey={null}
      showOwner={false}
      now={now}
      onOpen={() => undefined}
      onClear={() => undefined}
    />
  );
  const waits = () =>
    host.querySelectorAll('[title="Waiting for a reply"]').length;
  wide(true);
  await act(async () => root.render(list));
  expect(waits()).toBe(1);
  // The answered chat keeps its time.
  expect(host.querySelectorAll("time")).toHaveLength(1);
  await act(async () => root.render(null));
  wide(false);
  await act(async () => root.render(list));
  expect(waits()).toBe(1);
  expect(host.querySelectorAll("time")).toHaveLength(2);
  vi.unstubAllGlobals();
});

it("shows the seller's face by the name on a computer, and says a message didn't go", async () => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  await act(async () =>
    root.render(
      <ThreadList
        threads={[
          {
            ...thread(1),
            ownerId: "p1",
            ownerName: "Meera Fictional",
            lastDirection: "out",
            lastStatus: "failed",
          },
          { ...thread(2), lastDirection: "out", lastStatus: "read" },
        ]}
        filter={NO_FILTER}
        me={null}
        marks={{}}
        sla={null}
        activeKey={null}
        showOwner
        now={now}
        onOpen={() => undefined}
        onClear={() => undefined}
      />,
    ),
  );
  const [failed, read] = host.querySelectorAll(
    '[data-sx-feature="chats_thread_open"]',
  );
  expect(failed.querySelector('img[src="/v1/people/p1/photo"]')).not.toBeNull();
  expect(failed.textContent).toContain("Not sent");
  expect(read.textContent).toContain("Unassigned");
  expect(read.textContent).not.toContain("Not sent");
  vi.unstubAllGlobals();
});

it("tells times the same way with its formats made once", () => {
  const today = new Date(2026, 9, 24, 9, 5).toISOString();
  // The app's one clock, whatever the device's own is.
  expect(listTime(today, now)).toBe("9:05\u00a0am");
  expect(clockTime(new Date(2026, 9, 24, 15, 0).toISOString())).toBe(
    "3:00\u00a0pm",
  );
  expect(listTime(new Date(2026, 9, 23, 22, 0).toISOString(), now)).toBe(
    "Yesterday",
  );
  const older = new Date(2026, 8, 2, 10, 0).toISOString();
  expect(listTime(older, now)).toBe(
    new Date(older).toLocaleDateString("en-IN", {
      day: "numeric",
      month: "short",
    }),
  );
  expect(dayLabel(new Date(2026, 9, 24, 1, 0).toISOString(), now)).toBe(
    "Today",
  );
  expect(dayLabel(new Date(2025, 0, 3, 10, 0).toISOString(), now)).toBe(
    new Date(2025, 0, 3).toLocaleDateString("en-IN", {
      day: "numeric",
      month: "long",
      year: "numeric",
    }),
  );
});

it.each([360, 390, 768, 1440])(
  "anchors Whose chats below its trigger and inside a %i px viewport",
  async (width) => {
    const menuWidth = 168;
    const anchorLeft = width - 120;
    vi.stubGlobal("innerWidth", width);
    vi.stubGlobal("innerHeight", 800);
    const measureWidth = vi
      .spyOn(HTMLElement.prototype, "offsetWidth", "get")
      .mockReturnValue(menuWidth);
    try {
      await act(async () =>
        root.render(
          <div style={{ overflow: "hidden" }}>
            <ThreadFilters
              filter={NO_FILTER}
              onChange={vi.fn()}
              showScopes
              counts={{ waiting: 1 }}
              channels={["whatsapp"]}
            />
          </div>,
        ),
      );
      const trigger = host.querySelector<HTMLButtonElement>(
        'button[aria-haspopup="listbox"]',
      )!;
      vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue(
        new DOMRect(anchorLeft, 100, 88, 44),
      );
      await act(async () => trigger.click());

      const menu = host.querySelector<HTMLElement>(
        '[role="listbox"][aria-label="Whose chats"]',
      )!.parentElement!;
      expect(menu.getAttribute("popover")).toBe("manual");
      expect(menu.style.top).toBe("150px");
      const left = Number.parseFloat(menu.style.left);
      expect(left).toBeLessThan(anchorLeft);
      expect(left).toBeGreaterThanOrEqual(8);
      expect(left + menuWidth).toBe(width - 8);
    } finally {
      measureWidth.mockRestore();
      vi.unstubAllGlobals();
    }
  },
);
