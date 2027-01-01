import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { ChatThread } from "./chats-client";
import {
  ANSWER_MS,
  asMessage,
  enqueue,
  onAnswered,
  correct,
  onCorrected,
  onCrossed,
  outgoing,
  resetOutbox,
  retry,
  sentAgain,
  STALE_MS,
  startOutbox,
  withdraw,
  withOutgoing,
  type NewOutgoing,
} from "./outbox";

// Fictional ids and words only.
const LEAD = "11111111-1111-4111-8111-111111111111";
const ME = "person-a:team-1";
const words = (text: string): NewOutgoing => ({
  to: { channel: "whatsapp", leadId: LEAD, accountId: null },
  kind: "text",
  text,
});
const chat = {
  configured: true,
  connected: true,
  numbers: [],
  messages: [],
  windowOpen: true,
  optedIn: true,
  templates: [],
};
type Body = { text: string; commandId: string };
let posts: Body[];
let answer: (body: Body) => Promise<Response> | Response;
const ok = () => new Response(JSON.stringify(chat));
const no = (status: number, detail: string) =>
  new Response(JSON.stringify({ detail }), { status });
const offline = () => {
  throw new TypeError("offline");
};
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const states = () => outgoing().map((entry) => entry.state);

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  posts = [];
  answer = ok;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Body;
      posts.push(body);
      return answer(body);
    }),
  );
  startOutbox(ME);
});
afterEach(() => {
  resetOutbox();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("goes by itself once the line is back, under the same id", async () => {
  answer = offline;
  enqueue(words("Hello"));
  await tick();
  expect(states()).toEqual(["waiting"]);
  answer = ok;
  window.dispatchEvent(new Event("online"));
  await tick();
  expect(posts).toHaveLength(2);
  expect(posts[1].commandId).toBe(posts[0].commandId);
  expect(outgoing()).toEqual([]);
});

it("tries again without being asked, slower each time", async () => {
  answer = offline;
  enqueue(words("Hello"));
  await tick(12_000);
  expect(posts).toHaveLength(3);
  answer = ok;
  await tick(20_000);
  expect(outgoing()).toEqual([]);
  expect(new Set(posts.map((body) => body.commandId)).size).toBe(1);
});

it("keeps the order they were written in", async () => {
  answer = offline;
  enqueue(words("One"));
  enqueue(words("Two"));
  await tick();
  // Without a line the second is not even tried.
  expect(posts.map((body) => body.text)).toEqual(["One"]);
  answer = ok;
  await tick(5_000);
  expect(posts.map((body) => body.text)).toEqual(["One", "One", "Two"]);
});

it("a send without an answer never holds the next one", async () => {
  answer = (body) => (body.text === "One" ? new Promise(() => {}) : ok());
  enqueue(words("One"));
  enqueue(words("Two"));
  await tick(ANSWER_MS + 100);
  expect(posts.map((body) => body.text)).toContain("Two");
  expect(outgoing().map((entry) => entry.text)).toEqual(["One"]);
});

it("words on their way survive the app being closed", async () => {
  answer = offline;
  enqueue(words("My long answer"));
  await tick();
  const kept = { ...localStorage };
  resetOutbox();
  Object.entries(kept).forEach(([key, value]) =>
    localStorage.setItem(key, String(value)),
  );
  answer = ok;
  startOutbox(ME);
  await tick();
  expect(posts.at(-1)?.text).toBe("My long answer");
  expect(posts.at(-1)?.commandId).toBe(posts[0].commandId);
  expect(JSON.stringify({ ...localStorage })).not.toContain("My long answer");
});

it("never sends one person's words as another", async () => {
  answer = offline;
  enqueue(words("From A"));
  await tick();
  posts = [];
  answer = ok;
  startOutbox("person-b:team-1");
  window.dispatchEvent(new Event("online"));
  await tick(120_000);
  expect(posts).toEqual([]);
  expect(outgoing()).toEqual([]);
  startOutbox(ME);
  await tick();
  expect(posts.map((body) => body.text)).toEqual(["From A"]);
});

it("asks before it sends something an hour old", async () => {
  answer = offline;
  enqueue(words("I'm at the gate"));
  await tick();
  const tried = posts.length;
  vi.setSystemTime(Date.now() + STALE_MS + 1000);
  answer = ok;
  window.dispatchEvent(new Event("online"));
  await tick();
  expect(posts).toHaveLength(tried);
  expect(states()).toEqual(["ask"]);
  retry(outgoing()[0].id);
  await tick();
  expect(posts).toHaveLength(tried + 1);
  expect(outgoing()).toEqual([]);
});

it("keeps what the server refused, with its reason, and lets the next go", async () => {
  answer = (body) =>
    body.text === "One" ? no(409, "They asked you to stop.") : ok();
  enqueue(words("One"));
  enqueue(words("Two"));
  await tick();
  expect(outgoing()).toHaveLength(1);
  expect(outgoing()[0]).toMatchObject({
    text: "One",
    state: "failed",
    error: "They asked you to stop.",
  });
  // It never goes by itself again.
  await tick(300_000);
  expect(posts).toHaveLength(2);
  answer = ok;
  retry(outgoing()[0].id);
  await tick();
  expect(posts).toHaveLength(3);
  expect(posts[2].commandId).toBe(posts[0].commandId);
});

it("stops trying one message the server keeps breaking on", async () => {
  answer = () => no(500, "Something broke.");
  enqueue(words("One"));
  await tick(10 * 60_000);
  expect(posts).toHaveLength(6);
  expect(states()).toEqual(["failed"]);
});

it("an impatient second tap on Send again adds no second message", async () => {
  answer = offline;
  enqueue({ ...words(""), again: "m1" });
  enqueue({ ...words(""), again: "m1" });
  await tick();
  expect(outgoing()).toHaveLength(1);
  enqueue({ ...words("Hi"), replaces: "m2" });
  answer = ok;
  window.dispatchEvent(new Event("online"));
  await tick();
  expect(outgoing()).toEqual([]);
  // The old red one shows no more, also after the new one went.
  expect(sentAgain().has("m2")).toBe(true);
});

it("a file the app closed on says so and can't pretend to go again", async () => {
  answer = offline;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => offline()),
  );
  enqueue(
    { ...words(""), kind: "document", upload: true, filename: "plan.pdf" },
    new File(["fictional"], "plan.pdf", { type: "application/pdf" }),
  );
  await tick();
  const kept = { ...localStorage };
  resetOutbox();
  Object.entries(kept).forEach(([key, value]) =>
    localStorage.setItem(key, String(value)),
  );
  startOutbox(ME);
  expect(outgoing()[0]).toMatchObject({ state: "failed", lost: true });
  withdraw(outgoing()[0].id);
  expect(outgoing()).toEqual([]);
  expect(Object.keys(localStorage)).toEqual([]);
});

it("hands over the chat the server answered with", async () => {
  const seen = vi.fn();
  const stop = onAnswered(seen);
  enqueue(words("Hello"));
  await tick();
  stop();
  expect(seen).toHaveBeenCalledOnce();
  expect(seen.mock.calls[0][1]).toMatchObject({ channel: "whatsapp" });
});

/* ---------- The second look (24 Dec 2026) ---------- */

const KEEP = "sx.chats.out:";

it("one taken back in another tab never goes from this one", async () => {
  answer = offline;
  const id = enqueue(words("Not this"));
  await tick();
  const tried = posts.length;
  // The other tab's "Remove" (or its own send) takes it off this device.
  localStorage.removeItem(KEEP + id);
  answer = ok;
  window.dispatchEvent(new Event("online"));
  await tick(5_000);
  expect(posts).toHaveLength(tried);
  expect(outgoing()).toEqual([]);
});

it("asks about an hour-old one also when only the timer wakes", async () => {
  answer = offline;
  enqueue(words("I'm at the gate"));
  await tick();
  const tried = posts.length;
  vi.setSystemTime(Date.now() + STALE_MS + 1000);
  answer = ok;
  // No "online", no focus: the next try by itself.
  await tick(10_000);
  expect(posts).toHaveLength(tried);
  expect(states()).toEqual(["ask"]);
});

it("says no internet only when there is none", async () => {
  answer = () => no(503, "Busy.");
  enqueue(words("Hello"));
  await tick();
  expect(asMessage(outgoing()[0]).local).toMatchObject({
    stuck: true,
    line: true,
  });
  answer = offline;
  await tick(5_000);
  expect(asMessage(outgoing()[0]).local).toMatchObject({
    stuck: true,
    line: false,
  });
});

const row = (lastAt: string, more: Partial<ChatThread> = {}): ChatThread => ({
  key: "k",
  channel: "whatsapp",
  leadId: LEAD,
  leadName: "Asha Fictional",
  lastText: "Are you coming?",
  lastDirection: "in",
  lastAt,
  waiting: true,
  windowOpen: true,
  ...more,
});

it("a refused message never hides what they wrote after it", async () => {
  answer = () => no(409, "Not now.");
  enqueue(words("Old words"));
  await tick();
  expect(states()).toEqual(["failed"]);
  const before = row(new Date(Date.now() - 60_000).toISOString());
  expect(withOutgoing(before, outgoing())).toMatchObject({
    lastText: "Old words",
    lastStatus: "failed",
  });
  const after = row(new Date(Date.now() + 60_000).toISOString());
  expect(withOutgoing(after, outgoing())).toBe(after);
});

it("a photo that never reached WhatsApp keeps its file and goes again", async () => {
  const urls: string[] = [];
  let refuse = true;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      urls.push(url);
      const commandId = new URL(url, "https://x.test").searchParams.get(
        "commandId",
      );
      return new Response(
        JSON.stringify({
          ...chat,
          messages: [
            {
              id: `m-${urls.length}`,
              direction: "out",
              kind: "image",
              status: refuse ? "failed" : "sent",
              error: refuse ? "WhatsApp didn't answer." : null,
              again: false,
              at: new Date().toISOString(),
              commandId,
            },
          ],
        }),
      );
    }),
  );
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:1" }));
  enqueue(
    { ...words("The view"), kind: "image", upload: true, filename: "a.jpg" },
    new File(["fictional"], "a.jpg", { type: "image/jpeg" }),
  );
  await tick();
  expect(outgoing()).toHaveLength(1);
  expect(outgoing()[0]).toMatchObject({
    state: "failed",
    text: "The view",
    error: "WhatsApp didn't answer.",
    replaces: "m-1",
  });
  expect(sentAgain().has("m-1")).toBe(true);
  refuse = false;
  retry(outgoing()[0].id);
  await tick();
  expect(urls).toHaveLength(2);
  // A new try of its own: under the old id the server would answer the old one.
  expect(urls[1]).not.toBe(urls[0]);
  expect(outgoing()).toEqual([]);
});

it("never offers to send again what can't work", async () => {
  const photo = () =>
    enqueue(
      { ...words(""), kind: "image", upload: true, filename: "a.heic" },
      new File(["fictional"], "a.heic", { type: "image/heic" }),
    );
  // The server doesn't take this kind of file.
  const fetching = vi.fn(
    async (): Promise<Response> =>
      no(422, "WhatsApp doesn't take this kind of file."),
  );
  vi.stubGlobal("fetch", fetching);
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:1" }));
  const id = photo();
  await tick();
  expect(outgoing()[0]).toMatchObject({ state: "failed", useless: true });
  retry(id);
  await tick();
  expect(fetching).toHaveBeenCalledTimes(1);
  withdraw(id);
  // WhatsApp took the photo and they have no WhatsApp: the chat's own bubble
  // says so, and no copy waits here to be tried again.
  fetching.mockImplementation(
    async () =>
      new Response(
        JSON.stringify({
          ...chat,
          messages: [
            {
              id: "m-1",
              direction: "out",
              kind: "image",
              status: "failed",
              error: "This number can't get WhatsApp messages.",
              again: false,
              useless: true,
              at: new Date().toISOString(),
              commandId: outgoing()[0]!.id,
            },
          ],
        }),
      ),
  );
  photo();
  await tick();
  expect(outgoing()).toEqual([]);
});

it("asks once when somebody answered meanwhile, and never sends by itself", async () => {
  const crossed = vi.fn();
  const stop = onCrossed(crossed);
  answer = () =>
    new Response(JSON.stringify({ detail: "AI just answered them." }), {
      status: 409,
      headers: { "x-chat-crossed": "1" },
    });
  const id = enqueue({ ...words("Yes, it is"), seenId: "m-1", ready: true });
  await tick();
  expect(posts[0]).toMatchObject({ seenId: "m-1", ready: true });
  expect(outgoing()[0]).toMatchObject({
    state: "ask",
    error: "AI just answered them.",
  });
  expect(crossed).toHaveBeenCalledOnce();
  await tick(10 * 60_000);
  expect(posts).toHaveLength(1);
  // They read the other answer and still want theirs to go.
  answer = ok;
  retry(id);
  await tick();
  expect(posts).toHaveLength(2);
  expect(posts[1]).not.toHaveProperty("seenId");
  expect(posts[1].commandId).toBe(id);
  expect(outgoing()).toEqual([]);
  stop();
});

// Sales XRay leads/say/: the founder's approved price beside a wrong one.
it("keeps a held message here with the right price, back into the box or past it", async () => {
  const paths: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      paths.push(url);
      return answer(JSON.parse(String(init.body)) as Body);
    }),
  );
  answer = () =>
    new Response(
      JSON.stringify({ detail: "You wrote “₹175”. Approved: ₹199 each." }),
      { status: 409, headers: { "x-message-held": "1" } },
    );
  const back = vi.fn();
  const stop = onCorrected(back);
  const first = enqueue(words("One lamp is ₹175"));
  await tick();
  expect(outgoing()[0]).toMatchObject({
    state: "failed",
    held: true,
    error: "You wrote “₹175”. Approved: ₹199 each.",
  });
  // It never goes by itself.
  await tick(10 * 60_000);
  expect(paths).toHaveLength(1);
  correct(first);
  expect(back).toHaveBeenCalledWith(
    expect.objectContaining({ text: "One lamp is ₹175" }),
  );
  expect(outgoing()).toEqual([]);

  const second = enqueue(words("One lamp is ₹170"));
  await tick();
  answer = ok;
  retry(second, true);
  await tick();
  expect(paths.at(-1)).toContain("asItIs=true");
  expect(outgoing()).toEqual([]);
  stop();
});
