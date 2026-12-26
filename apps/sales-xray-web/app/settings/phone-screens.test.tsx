// @vitest-environment happy-dom
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Settings on a phone (owner, 18 Dec 2026: "all the screens must be updated").
// The rows are new; what each setting does, and what it sends, is not.
const mocks = vi.hoisted(() => ({
  notify: vi.fn(),
  view: null as unknown,
  saved: [] as unknown[],
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a {...props} href={href} />
  ),
}));
vi.mock("../notice-center", () => ({ notify: mocks.notify }));
vi.mock("../sounds/player", () => ({
  playSound: () => true,
  stopSound: () => undefined,
  isPlaying: () => false,
}));
vi.mock("../sounds/prefs", async (original) => ({
  ...(await original<typeof import("../sounds/prefs")>()),
  readSounds: async () => mocks.view,
  saveTeam: async (team: Record<string, string>, sellersPick: boolean) => {
    mocks.saved.push({ team, sellersPick });
    return { ...(mocks.view as object), sellers_pick: sellersPick };
  },
}));

import { SX_EVENTS } from "../sounds/library";
import { NotificationPrefs } from "./notification-prefs";
import { PhoneAction, PhoneFold, PhoneLink, PhoneRows } from "./phone-rows";
import { MySounds, TeamSounds } from "./sounds";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement, root: Root;
const at = (computer: boolean) =>
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: computer && query.includes("min-width"),
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    })),
  );
const draw = (screen: ReactNode) => act(async () => root.render(screen));
const rows = () =>
  [...host.querySelectorAll("[data-phone-rows] li")].map(
    (row) => row.textContent,
  );
const named = (name: string) =>
  [...host.querySelectorAll<HTMLElement>("button, a, [role='switch']")].find(
    (item) =>
      item.getAttribute("aria-label") === name ||
      item.textContent?.startsWith(name),
  );

beforeEach(() => {
  at(false);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  mocks.saved = [];
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  mocks.notify.mockClear();
});

describe("the rows", () => {
  it("opens under its own row, and draws what it holds only then", async () => {
    await draw(
      <PhoneRows name="Company">
        <PhoneFold title="City" value="Add" adds>
          <input aria-label="City" />
        </PhoneFold>
      </PhoneRows>,
    );
    const row = named("City")!;
    expect(row.getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelector("input")).toBeNull();
    await act(async () => row.click());
    expect(row.getAttribute("aria-expanded")).toBe("true");
    const under = document.getElementById(row.getAttribute("aria-controls")!)!;
    expect(under.querySelector("input")).not.toBeNull();
    // Closed again: out of reach of a tap or the keyboard, the words kept.
    await act(async () => row.click());
    expect(under.hasAttribute("inert")).toBe(true);
    expect(under.querySelector("input")).not.toBeNull();
  });

  it("tells a row that leads somewhere from one that only says something", async () => {
    const tap = vi.fn();
    await draw(
      <PhoneRows name="Help">
        <PhoneLink title="Sounds" href="/settings/sounds" />
        <PhoneLink title="Private calls" value="Never logged" />
        <PhoneAction title="Sign out" danger onTap={tap} />
        <PhoneAction title="Busy" busy onTap={tap} />
      </PhoneRows>,
    );
    expect(named("Sounds")?.getAttribute("href")).toBe("/settings/sounds");
    expect(named("Private calls")).toBeUndefined();
    await act(async () => named("Sign out")!.click());
    await act(async () => named("Busy")!.click());
    expect(tap).toHaveBeenCalledTimes(1);
  });

  it("adds nothing around a screen's own parts on a computer", async () => {
    at(true);
    await draw(
      <PhoneRows label="Work">
        <PhoneFold title="Hours">
          <p>Mon to Sat</p>
        </PhoneFold>
      </PhoneRows>,
    );
    expect(host.innerHTML).toBe("<p>Mon to Sat</p>");
  });
});

describe("Phone & alerts", () => {
  const prefs = {
    new_enquiry: true,
    chats: true,
    follow_up_due: true,
    missed_follow_up: true,
    team_alerts: true,
    due_lead_minutes: 0,
    quiet: true,
    working_hours: "10:30 am–7:00 pm, Mon–Sat",
    manager: false,
    phones: 1,
  };
  it("saves a switch and the follow-up's timing as a computer does", async () => {
    const sent: { method: string; path: string; body: unknown }[] = [];
    let mine: Record<string, unknown> = prefs;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string, init: RequestInit = {}) => {
        const body = init.body ? JSON.parse(String(init.body)) : null;
        sent.push({ method: init.method ?? "GET", path, body });
        return new Response(JSON.stringify((mine = { ...mine, ...body })));
      }),
    );
    await draw(<NotificationPrefs />);
    expect(host.textContent).toContain("10:30 am–7:00 pm, Mon–Sat");
    const flip = (name: string) =>
      act(async () =>
        [...host.querySelectorAll("label")]
          .find((row) => row.textContent?.startsWith(name))!
          .querySelector("input")!
          .click(),
      );
    // A seller has no team alerts to turn off.
    expect(host.textContent).not.toContain("Team alerts");
    await flip("Missed follow-up");
    expect(sent.at(-1)).toMatchObject({
      method: "PUT",
      path: "/v1/lead-desk/notifications",
      body: { missed_follow_up: false },
    });
    // Chats are heard on their own, whatever New enquiry says.
    await flip("Chats");
    expect(sent.at(-1)?.body).toMatchObject({ chats: false });
    const early = host.querySelectorAll<HTMLElement>('[role="radio"]')[1]!;
    await act(async () => early.click());
    expect(sent.at(-1)).toMatchObject({
      method: "PUT",
      path: "/v1/lead-desk/notifications",
      body: { due_lead_minutes: 15 },
    });
  });
});

describe("Sounds", () => {
  const view = (over: Record<string, unknown> = {}) => ({
    events: SX_EVENTS.map((event) => ({
      id: event.id,
      team: event.default,
      mine: event.id === "sx.report_ready" ? "warm-v1.success" : null,
      plays: event.id === "sx.report_ready" ? "warm-v1.success" : event.default,
    })),
    sellers_pick: true,
    manager: false,
    own_picks: 1,
    ...over,
  });

  it("gives each moment a row, says which are yours, and opens the picker", async () => {
    mocks.view = view();
    await draw(<MySounds />);
    const list = rows();
    for (const name of ["New lead", "New message", "Follow-up due"])
      expect(list.some((row) => row?.startsWith(name))).toBe(true);
    expect(list.filter((row) => row?.endsWith("Yours"))).toHaveLength(1);
    // Only managers set the team's.
    expect(named("Sounds for everyone")).toBeUndefined();
    await act(async () => named("New lead")!.click());
    expect(document.querySelector("dialog")?.textContent).toContain(
      "Phone default",
    );
  });

  it("offers nothing to tap when the owner sets them", async () => {
    mocks.view = view({ sellers_pick: false });
    await draw(<MySounds />);
    expect(rows().some((row) => row?.startsWith("New lead"))).toBe(true);
    expect(named("New lead")).toBeUndefined();
  });

  it("keeps the team's switch and its reset", async () => {
    mocks.view = view({ manager: true });
    await draw(<TeamSounds />);
    await act(async () => named("Sellers can pick their own sounds")!.click());
    expect(mocks.saved.at(-1)).toEqual({ team: {}, sellersPick: false });
    await act(async () => named("Reset to the app’s sounds")!.click());
    expect(mocks.saved.at(-1)).toEqual({
      team: Object.fromEntries(
        SX_EVENTS.map((event) => [event.id, event.default]),
      ),
      sellersPick: false,
    });
  });
});

it("never lets a phone's Settings style reach a computer", () => {
  const sheets: string[] = [];
  const walk = (folder: string) => {
    for (const item of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, item.name);
      if (item.isDirectory()) walk(path);
      else if (item.name.endsWith(".module.css")) sheets.push(path);
    }
  };
  walk(join(__dirname, ".."));
  const loose: string[] = [];
  for (const path of sheets) {
    const css = readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    if (!css.includes("data-settings-layer")) continue;
    const around: string[] = [];
    for (const [, head, mark] of css.matchAll(/([^{};]*)([{};])/g)) {
      if (mark === "{") {
        if (
          head!.includes("[data-settings-layer]") &&
          !around.some((rule) => rule.includes("max-width: 899.98px"))
        )
          loose.push(`${path}: ${head!.trim()}`);
        around.push(head!.trim());
      } else if (mark === "}") around.pop();
    }
  }
  expect(loose).toEqual([]);
});
