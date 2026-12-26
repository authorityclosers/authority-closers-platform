import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { setKeptStoreForTests } from "../shell/kept-data";
import { WorkspaceAccessContext } from "../workspace-access";
import { resetHere } from "./here";
import { resetLive, watchList } from "./live";
import { resetOutbox } from "./outbox";
import { ThreadView } from "./thread-view";

const LEAD = "11111111-1111-4111-8111-111111111111";
const ACCOUNT = "33333333-3333-4333-8333-333333333333";
const at = (ms = 0) => new Date(Date.now() + ms).toISOString();

type Row = Record<string, unknown>;
let root: Root;
let host: HTMLDivElement;
let messages: Row[];
let news: Row | null;
let known: boolean;
let asks: string[];
let reads: number;
let view: "visible" | "hidden";
let broken: number;
let hangs: boolean;

const theirs = (id: string, text: string, ms = 0): Row => ({
  id,
  direction: "in",
  kind: "text",
  text,
  status: "received",
  at: at(ms),
});
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  view = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => view);
  asks = [];
  reads = 0;
  known = true;
  broken = 0;
  hangs = false;
  messages = [theirs("w1", "Is the Sunday visit on?", -60_000)];
  news = { mark: "a", chat: "1", last: "w1", ai: false };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/chats/news")) {
        asks.push(url);
        if (hangs)
          return new Promise<Response>((_, fail) =>
            init!.signal!.addEventListener("abort", () =>
              fail(new DOMException("Aborted", "AbortError")),
            ),
          );
        if (!known) return json({ detail: "Not Found" }, 404);
        const mark = new URL(url, "http://x").searchParams.get("mark");
        return mark && mark === news?.mark
          ? new Response(null, { status: 204 })
          : json(news);
      }
      if (url.endsWith(`/leads/${LEAD}/whatsapp`)) {
        reads += 1;
        if (broken-- > 0) throw new TypeError("Load failed");
        return json({
          configured: true,
          connected: true,
          numbers: [
            {
              id: ACCOUNT,
              displayNumber: "+91 99990 10009",
              verifiedName: "Fictional Homes",
              autoReplies: {},
            },
          ],
          messages,
          windowOpen: true,
          windowClosesAt: at(3_600_000),
          optedIn: true,
          templates: [],
        });
      }
      return json({ detail: "No." }, 404);
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  resetLive();
  resetHere();
  resetOutbox();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const pass = (ms: number) =>
  act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
/** Second by second, each with its own render, as on a screen. */
const seconds = async (count: number) => {
  for (let second = 0; second < count; second += 1) await pass(1_000);
};
const open = async () => {
  await act(async () =>
    root.render(
      <ThreadView
        thread={{
          key: "k",
          channel: "whatsapp",
          leadId: LEAD,
          accountId: ACCOUNT,
          waId: null,
          leadName: "Asha",
          unread: 0,
        }}
        onBack={() => {}}
        onChanged={() => {}}
      />,
    ),
  );
  await pass(0);
};
const talk = () => host.querySelector("[aria-live]")!.textContent ?? "";

it("shows a new message about a second after it came, and reads the chat only then", async () => {
  await open();
  expect(reads).toBe(1);
  await pass(10_000);
  // Asked every second; nothing new, so the chat was not read again.
  expect(reads).toBe(1);
  expect(asks.length).toBeGreaterThanOrEqual(9);
  expect(asks.length).toBeLessThanOrEqual(11);

  messages = [...messages, theirs("w2", "And is there parking?")];
  news = { mark: "b", chat: "2", last: "w2", ai: false };
  await pass(1_050);
  expect(talk()).toContain("And is there parking?");
  expect(reads).toBe(2);
  expect(
    host.querySelector('[data-message="w2"]')!.hasAttribute("data-fresh"),
  ).toBe(true);
  expect(
    host.querySelector('[data-message="w1"]')!.hasAttribute("data-fresh"),
  ).toBe(false);
});

it("a message between the two first answers is not missed", async () => {
  await open();
  messages = [...messages, theirs("w2", "One more thing")];
  news = { mark: "b", chat: "2", last: "w2", ai: false };
  await pass(1_050); // the very first question
  expect(talk()).toContain("One more thing");
});

it("a chat that didn't load after the news is read again, not a minute later", async () => {
  await open();
  await pass(1_050);
  broken = 1;
  messages = [...messages, theirs("w2", "Still there?")];
  news = { mark: "b", chat: "2", last: "w2", ai: false };
  await seconds(1);
  expect(talk()).not.toContain("Still there?");
  await seconds(5);
  expect(talk()).toContain("Still there?");
  expect(reads).toBe(3);
});

it("a question that hangs is given up; coming back asks a new one at once", async () => {
  await open();
  await pass(1_050);
  hangs = true;
  await pass(1_050);
  const stuck = asks.length;
  await pass(5_000);
  expect(asks).toHaveLength(stuck);
  hangs = false;
  messages = [...messages, theirs("w2", "Back again")];
  news = { mark: "b", chat: "2", last: "w2", ai: false };
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(10);
  });
  expect(talk()).toContain("Back again");

  hangs = true;
  await pass(1_050);
  hangs = false;
  const before = asks.length;
  await pass(16_000); // given up after ten seconds, asked again five later
  expect(asks.length).toBeGreaterThan(before);
});

it("AI is typing until its answer stands there, never both", async () => {
  await open();
  await pass(1_050);
  news = { mark: "b", chat: "1", last: "w1", ai: true };
  await pass(1_050);
  expect(talk()).toContain("AI is typing");
  await pass(4_000);
  expect(talk()).toContain("AI is typing");

  messages = [
    ...messages,
    {
      id: "w2",
      direction: "out",
      kind: "text",
      text: "Yes, from ten to seven.",
      status: "sent",
      auto: "ai_reply",
      at: at(),
    },
  ];
  news = { mark: "c", chat: "2", last: "w2", ai: false };
  await pass(1_050);
  expect(talk()).toContain("Yes, from ten to seven.");
  expect(talk()).not.toContain("AI is typing");
});

it("the bubble leaves when the answer went to a person instead", async () => {
  await open();
  news = { mark: "b", chat: "1", last: "w1", ai: true };
  await pass(1_050);
  expect(talk()).toContain("AI is typing");
  news = { mark: "c", chat: "1", last: "w1", ai: false };
  await pass(3_000);
  expect(talk()).not.toContain("is typing");
});

it("names the teammate at the keys, and never says that the customer types", async () => {
  await open();
  news = { mark: "b", chat: "1", last: "w1", ai: false, typing: "Ravi" };
  await pass(1_050);
  expect(talk()).toContain("Ravi is typing");
  expect(host.textContent).not.toContain("Asha is typing");
});

it("asks slower once it is quiet, not at all while hidden, at once on coming back", async () => {
  await open();
  const during = async (ms: number) => {
    const before = asks.length;
    await pass(ms);
    return asks.length - before;
  };
  expect(await during(60_000)).toBeGreaterThan(55);
  await pass(3 * 60_000);
  const calm = await during(60_000);
  expect(calm).toBeGreaterThanOrEqual(29);
  expect(calm).toBeLessThanOrEqual(31);
  await pass(7 * 60_000);
  const quiet = await during(60_000);
  expect(quiet).toBeGreaterThanOrEqual(11);
  expect(quiet).toBeLessThanOrEqual(13);
  await act(async () => void window.dispatchEvent(new Event("pointerdown")));
  expect(await during(10_000)).toBeGreaterThanOrEqual(9);

  view = "hidden";
  document.dispatchEvent(new Event("visibilitychange"));
  expect(await during(5 * 60_000)).toBe(0);
  view = "visible";
  const away = asks.length;
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(asks.length).toBe(away + 1);
});

it("the whole chat is still read once a minute, for what no news tells", async () => {
  await open();
  await seconds(5 * 60);
  expect(reads).toBeGreaterThanOrEqual(5);
  expect(reads).toBeLessThanOrEqual(6);
});

it("a server without the question: the chat is read every six seconds, as before", async () => {
  known = false;
  await open();
  await seconds(61);
  expect(asks).toHaveLength(1);
  expect(reads).toBeGreaterThanOrEqual(10);
});

it("the list hears of a new message within three seconds, and only then", async () => {
  const read = vi.fn();
  const end = watchList(read);
  news = { mark: "l1", ai: false, list: "x" };
  await pass(9_100);
  expect(asks).toHaveLength(3);
  expect(read).not.toHaveBeenCalled();
  news = { mark: "l2", ai: false, list: "y" };
  await pass(3_050);
  expect(read).toHaveBeenCalledTimes(1);
  end();
  await pass(30_000);
  expect(asks).toHaveLength(4);
});

it("opens on the kept chat at once, and live news still replaces it", async () => {
  setKeptStoreForTests({
    all: async () => [],
    put: async () => undefined,
    drop: async () => undefined,
    clear: async () => undefined,
  });
  let confirmed = true;
  const show = () =>
    act(async () =>
      root.render(
        <WorkspaceAccessContext.Provider
          value={{
            status: "ready",
            authenticated: true,
            confirmed,
            context: {
              personId: "ravi",
              sessionId: "s1",
              tenantId: "demo-homes",
            },
            retry: () => undefined,
          }}
        >
          <ThreadView
            thread={{
              key: "k",
              channel: "whatsapp",
              leadId: LEAD,
              accountId: ACCOUNT,
              waId: null,
              leadName: "Asha",
              unread: 0,
            }}
            onBack={() => {}}
            onChanged={() => {}}
          />
        </WorkspaceAccessContext.Provider>,
      ),
    );
  try {
    await show();
    await pass(0);
    expect(talk()).toContain("Is the Sunday visit on?");
    await act(async () => root.render(null));
    // The next start: nothing of it until the server has said who is here.
    confirmed = false;
    broken = 1;
    messages = [...messages, theirs("w2", "And is there parking?")];
    news = { mark: "b", chat: "2", last: "w2", ai: false };
    await show();
    expect(host.textContent).not.toContain("Is the Sunday visit on?");
    confirmed = true;
    await show();
    expect(talk()).toContain("Is the Sunday visit on?");
    expect(talk()).not.toContain("And is there parking?");
    // Its own read failed, so the news still has it read: the copy was never
    // taken for the answer.
    await seconds(7);
    expect(talk()).toContain("And is there parking?");
    // And the bubble works over it.
    news = { mark: "c", chat: "2", last: "w2", ai: true };
    await pass(1_050);
    expect(host.textContent).toContain("AI is typing");
  } finally {
    setKeptStoreForTests(null);
  }
});
