// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  notify: vi.fn(),
  played: [] as string[],
  view: null as unknown,
  saved: [] as unknown[],
  team: [] as unknown[],
  refuse: null as Error | null,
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
  playSound: (choice: string) => {
    mocks.played.push(choice);
    return true;
  },
  stopSound: () => undefined,
  isPlaying: () => false,
}));
vi.mock("../sounds/prefs", async (original) => ({
  ...(await original<typeof import("../sounds/prefs")>()),
  readSounds: async () => {
    if (mocks.view instanceof Error) throw mocks.view;
    return mocks.view;
  },
  saveMine: async (_view: unknown, mine: Record<string, string | null>) => {
    mocks.saved.push(mine);
    const view = mocks.view as {
      events: {
        id: string;
        team: string;
        mine: string | null;
        plays: string;
      }[];
    };
    return {
      ...view,
      events: view.events.map((row) =>
        row.id in mine
          ? { ...row, mine: mine[row.id], plays: mine[row.id] ?? row.team }
          : row,
      ),
    };
  },
  saveTeam: async (team: Record<string, string>, sellersPick: boolean) => {
    if (mocks.refuse) throw mocks.refuse;
    mocks.team.push({ team, sellersPick });
    return { ...(mocks.view as object), sellers_pick: sellersPick };
  },
}));

import { SX_EVENTS } from "../sounds/library";
import { RowsOnDesk } from "./phone-rows";
import { MySounds, TeamSounds } from "./sounds";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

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

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  mocks.played = [];
  mocks.saved = [];
  mocks.team = [];
  mocks.refuse = null;
  mocks.notify.mockReset();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const button = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) =>
      item.textContent?.trim() === name ||
      item.getAttribute("aria-label") === name,
  );

it("lists every moment in one card, the library's order, the team's or mine", async () => {
  mocks.view = view();
  await act(async () =>
    root.render(
      <RowsOnDesk>
        <MySounds />
      </RowsOnDesk>,
    ),
  );
  const list = host.querySelector('[aria-label="Your sounds"]')!;
  expect(
    [...list.querySelectorAll("small")].map(
      (sound) => sound.parentElement!.firstChild!.textContent,
    ),
  ).toEqual([
    "Incoming call",
    "New lead",
    "New message",
    "Follow-up due",
    "Call report ready",
    "Upload problem",
    "Payment or sale",
  ]);
  expect(host.textContent).toContain("Warm V2 · Ringtone");
  expect(host.textContent).toContain("Warm V1 · Success");
  // One word where it is yours; nothing where it is the team's.
  expect(host.textContent).toContain("Yours");
  expect(host.textContent).not.toContain("Team default");
  // Why a phone may play another sound is a row of its own.
  expect(host.textContent).toContain("Hear a different sound?");
  // Every row is a 44 px tap that opens its picker, with a telemetry name.
  const rows = host.querySelectorAll('button[data-sx-feature="sound_open"]');
  expect(rows).toHaveLength(7);
});

it("picks from the sheet: hear it, pick it, Done saves mine and says when it plays", async () => {
  mocks.view = view();
  await act(async () =>
    root.render(
      <RowsOnDesk>
        <MySounds />
      </RowsOnDesk>,
    ),
  );
  const lead = [
    ...host.querySelectorAll<HTMLButtonElement>(
      'button[data-sx-feature="sound_open"]',
    ),
  ].find((row) => row.textContent?.includes("New lead"));
  await act(async () => lead?.click());
  const sheet = document.querySelector("dialog");
  expect(sheet?.textContent).toContain("Glass");
  expect(sheet?.textContent).toContain("Synth A · Mention");
  expect(sheet?.textContent).toContain("Phone default");
  // ▶ plays without picking.
  await act(async () => button("Play Pulse V2 · Mention")?.click());
  expect(mocks.played).toEqual(["pulse-v2.mention"]);
  // Picking plays it once too, then Done saves it as mine.
  const pick = [
    ...(sheet?.querySelectorAll<HTMLButtonElement>(
      'button[data-sx-feature="sound_pick"]',
    ) ?? []),
  ].find((item) => item.textContent?.includes("Warm V3 · Mention"));
  await act(async () => pick?.click());
  expect(mocks.played.at(-1)).toBe("warm-v3.mention");
  await act(async () => button("Done")?.click());
  expect(mocks.saved).toEqual([{ "sx.new_lead": "warm-v3.mention" }]);
  expect(mocks.notify).toHaveBeenCalledWith(
    expect.objectContaining({
      tone: "success",
      title: "Saved for you",
      message: "Warm V3 · Mention plays on your next new lead.",
    }),
  );
});

it("goes back to the team's sound, and locks the rows when sellers can't pick", async () => {
  mocks.view = view();
  await act(async () =>
    root.render(
      <RowsOnDesk>
        <MySounds />
      </RowsOnDesk>,
    ),
  );
  const report = [
    ...host.querySelectorAll<HTMLButtonElement>(
      'button[data-sx-feature="sound_open"]',
    ),
  ].find((row) => row.textContent?.includes("Call report ready"));
  await act(async () => report?.click());
  await act(async () => button("Use team default")?.click());
  expect(mocks.saved).toEqual([{ "sx.report_ready": null }]);
  await act(async () => root.unmount());
  root = createRoot(host);
  mocks.view = view({ sellers_pick: false });
  await act(async () =>
    root.render(
      <RowsOnDesk>
        <MySounds />
      </RowsOnDesk>,
    ),
  );
  expect(
    host.querySelectorAll('button[data-sx-feature="sound_open"]'),
  ).toHaveLength(0);
  expect(host.textContent).toContain("Your owner sets these");
});

it("lets the owner set the team's sound per moment, who may pick their own, and reset", async () => {
  const given = view({ manager: true });
  mocks.view = given;
  await act(async () =>
    root.render(
      <RowsOnDesk>
        <TeamSounds />
      </RowsOnDesk>,
    ),
  );
  // One status line that follows the switch.
  expect(
    host.querySelector('section[aria-label="Who picks"]')?.textContent,
  ).toContain("1 person has");
  const rows = [
    ...host.querySelectorAll<HTMLButtonElement>(
      '[aria-label="Sounds for everyone"] button[aria-expanded]',
    ),
  ];
  expect(rows).toHaveLength(7);
  await act(async () => rows[0]!.click());
  expect(
    host.querySelectorAll('[data-sx-feature="team_sound_pick"]'),
  ).toHaveLength(1);
  await act(async () => button("Play Warm V2 · Ringtone")?.click());
  expect(mocks.played).toEqual(["warm-v2.ringtone"]);
  await act(async () =>
    host.querySelector<HTMLButtonElement>('button[role="switch"]')?.click(),
  );
  expect(mocks.team.at(-1)).toEqual({ team: {}, sellersPick: false });
  const before = Object.fromEntries(
    given.events.map((event) => [event.id, event.team]),
  );
  await act(async () => button("Reset to the app’s sounds")?.click());
  expect(mocks.team.at(-1)).toEqual(
    expect.objectContaining({
      team: Object.fromEntries(
        SX_EVENTS.map((event) => [event.id, event.default]),
      ),
    }),
  );
  expect(mocks.notify).toHaveBeenCalledWith(
    expect.objectContaining({ title: "Saved for everyone" }),
  );
  // One tap changed everyone's sounds: one tap brings them back.
  const undo = mocks.notify.mock.calls.at(-1)?.[0].action;
  expect(undo?.label).toBe("Undo");
  await act(async () => undo?.run());
  expect(mocks.team.at(-1)).toEqual(expect.objectContaining({ team: before }));
});

it("says so when the team's sounds can't be saved, and stays on the page", async () => {
  mocks.view = view({ manager: true });
  mocks.refuse = new Error("offline");
  await act(async () =>
    root.render(
      <RowsOnDesk>
        <TeamSounds />
      </RowsOnDesk>,
    ),
  );
  await act(async () =>
    host.querySelector<HTMLButtonElement>('button[role="switch"]')?.click(),
  );
  expect(mocks.notify).toHaveBeenCalledWith(
    expect.objectContaining({
      tone: "error",
      title: "That wasn’t saved",
      message: "Check your connection and try again.",
    }),
  );
  expect(host.querySelector("[data-didnt-load]")).toBeNull();
});

it("says what the switch does now, and shows short one-line names", async () => {
  mocks.view = view({ manager: true, sellers_pick: false, own_picks: 3 });
  await act(async () =>
    root.render(
      <RowsOnDesk>
        <TeamSounds />
      </RowsOnDesk>,
    ),
  );
  expect(host.textContent).toContain("Everyone hears the sounds below");
  expect(host.textContent).toContain("New lead");
  expect(host.textContent).not.toContain("given to me");
});

it.each([
  ["Your sounds", MySounds],
  ["The team’s sounds", TeamSounds],
])("offers Try again when %s can't be read", async (what, Page) => {
  mocks.view = new Error("offline");
  await act(async () =>
    root.render(
      <RowsOnDesk>
        <Page />
      </RowsOnDesk>,
    ),
  );
  const card = host.querySelector("[data-didnt-load]")!;
  expect(card.textContent).toContain(`${what} didn't load`);
  mocks.view = view({ manager: true });
  await act(async () => button("Try again")!.click());
  expect(host.querySelector("[data-didnt-load]")).toBeNull();
  expect(host.textContent).toContain("New lead");
});

it("sends a seller to their own sounds from the team's page", async () => {
  mocks.view = view();
  await act(async () =>
    root.render(
      <RowsOnDesk>
        <TeamSounds />
      </RowsOnDesk>,
    ),
  );
  expect(host.textContent).toContain(
    "Your owner or an admin sets the team’s sounds.",
  );
  expect(host.querySelector('a[href="/settings/sounds"]')).not.toBeNull();
});
