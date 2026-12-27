import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { resetChatsStore } from "../chats/chats-store";
import { startConnect } from "../leads/app-connect";
import { desktopInFront, followFront } from "./desktop-app";
import { CHATS_EVERY_MS, DesktopWatch } from "./desktop-watch";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
let threads: Record<string, unknown>[];
let choices: Record<string, unknown>;
let app: Record<
  "state" | "notice" | "signIn" | "about",
  ReturnType<typeof vi.fn>
>;
const openPlace = vi.fn();
const openSearch = vi.fn();

const row = (id: string) => ({
  key: `whatsapp:${id}`,
  channel: "whatsapp",
  leadId: id,
  leadName: `Lead ${id}`,
  lastText: "What is the price?",
  lastAt: new Date().toISOString(),
  lastId: `m${id}`,
  waiting: true,
  windowOpen: true,
  waitingSince: new Date().toISOString(),
  ownerId: "me",
  turn: { state: "waiting_for_person" },
});
const answers = (url: string): unknown => {
  if (url.includes("/chats")) return { threads };
  if (url.includes("/my-day"))
    return { person_id: "me", do_now: [], today: {}, progress: [] };
  if (url.includes("/notifications"))
    return { chats: true, manager: false, working_hours: null, ...choices };
  return { url: "https://accounts.google.com/o/oauth2/v2/auth?x=1" };
};
const says = (detail: unknown) =>
  !window.dispatchEvent(
    new CustomEvent("sx-computer", { detail, cancelable: true }),
  );
const settle = async (ms = 0) =>
  act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const show = (signedIn: boolean | null, live: boolean) =>
  act(async () =>
    root.render(
      <DesktopWatch
        signedIn={signedIn}
        live={live}
        personId="me"
        openPlace={openPlace}
        openSearch={openSearch}
      />,
    ),
  );

beforeEach(() => {
  vi.useFakeTimers();
  threads = [row("1")];
  choices = {};
  app = {
    state: vi.fn(async () => null),
    notice: vi.fn(async () => true),
    signIn: vi.fn(async () => true),
    about: vi.fn(async () => ({ version: "1", system: "mac", front: false })),
  };
  vi.stubGlobal("SXComputer", app);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown) => Response.json(answers(String(input)))),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  resetChatsStore();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("tells the app who waits, and a new chat once, also while put away", async () => {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  await show(true, true);
  await settle(CHATS_EVERY_MS);
  expect(app.state).toHaveBeenLastCalledWith(
    expect.objectContaining({ signedIn: true, waiting: 1, dark: false }),
  );
  expect(app.notice).not.toHaveBeenCalled();
  threads = [row("1"), row("2")];
  await settle(CHATS_EVERY_MS);
  await settle(CHATS_EVERY_MS);
  expect(app.state).toHaveBeenLastCalledWith(
    expect.objectContaining({ waiting: 2 }),
  );
  expect(app.notice).toHaveBeenCalledTimes(1);
  expect(app.notice.mock.calls[0][0]).toMatchObject({
    title: "Lead 2",
    open: "/chats#chat=whatsapp:2",
  });
});

it.each([
  { quiet: false, told: 1 },
  { quiet: true, told: 0 },
])("on a day off, quiet $quiet tells $told", async ({ quiet, told }) => {
  vi.setSystemTime(new Date("2026-12-27T06:00:00Z"));
  choices = { quiet, working_hours: "9:00 am–12:30 pm, Tue, Sat" };
  threads = [row("1")];
  await show(true, true);
  await settle(CHATS_EVERY_MS);
  threads = [row("1"), row("2")];
  await settle(CHATS_EVERY_MS);
  expect(app.notice).toHaveBeenCalledTimes(told);
});

it("keeps still until it knows, and empties the app after signing out", async () => {
  await show(null, false);
  expect(app.state).not.toHaveBeenCalled();
  await show(false, false);
  await settle(CHATS_EVERY_MS);
  expect(app.state.mock.calls).toEqual([[{ signedIn: false, dark: false }]]);
  expect(fetch).not.toHaveBeenCalled();
});

it("opens a chat and the search the app asks for, and leaves the rest", async () => {
  await show(true, false);
  expect(says({ open: "/chats#chat=whatsapp:1" })).toBe(true);
  expect(openPlace).toHaveBeenCalledWith("/chats#chat=whatsapp:1");
  expect(says({ search: true })).toBe(true);
  expect(openSearch).toHaveBeenCalledOnce();
  expect(says({ front: true })).toBe(false);
  await show(false, false);
  expect(says({ search: true })).toBe(false);
});

it("opens another chat while Chats is on screen, and the list again", async () => {
  await show(true, false);
  const moves = vi.fn();
  window.addEventListener("hashchange", moves);
  const kept = { router: "its own", sxChatOverList: true };
  window.history.replaceState(kept, "", "/chats#chat=whatsapp:1");
  const entries = window.history.length;
  says({ open: "/chats#chat=whatsapp:2" });
  expect(window.location.hash).toBe("#chat=whatsapp:2");
  expect(window.history.state).toEqual(kept);
  expect(window.history.length).toBe(entries);
  says({ open: "/chats#chat=whatsapp:2" });
  expect(moves).toHaveBeenCalledTimes(1);
  says({ open: "/chats" });
  expect(window.location.hash).toBe("");
  expect(openPlace).not.toHaveBeenCalled();
  says({ open: "/leads?lead=1" });
  expect(openPlace).toHaveBeenCalledWith("/leads?lead=1");
  window.removeEventListener("hashchange", moves);
  window.history.replaceState(null, "", "/");
});

it("says it doesn't know yet until the chats are read", async () => {
  let answer: (with_: Response) => void = () => undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn((input: unknown) =>
      String(input).includes("/chats")
        ? new Promise<Response>((done) => (answer = done))
        : Promise.resolve(Response.json(answers(String(input)))),
    ),
  );
  await show(true, true);
  await settle(CHATS_EVERY_MS);
  expect(app.state).toHaveBeenLastCalledWith(
    expect.objectContaining({ signedIn: true, waiting: null }),
  );
  answer(Response.json({ threads: [] }));
  await settle();
  expect(app.state).toHaveBeenLastCalledWith(
    expect.objectContaining({ waiting: 0 }),
  );
});

it("believes the app about being in front", async () => {
  const stop = followFront();
  await settle();
  expect(desktopInFront()).toBe(false);
  says({ front: true });
  expect(desktopInFront()).toBe(true);
  says({ front: false });
  expect(desktopInFront()).toBe(false);
  stop();
  expect(desktopInFront()).toBe(true);
});

it("connects through the computer's own browser", async () => {
  expect(await startConnect("google")).toBeNull();
  expect(app.signIn).toHaveBeenCalledWith(
    "https://accounts.google.com/o/oauth2/v2/auth?x=1",
  );
  app.signIn.mockResolvedValueOnce(false);
  expect(await startConnect("google")).toMatchObject({ result: "failed" });
});
