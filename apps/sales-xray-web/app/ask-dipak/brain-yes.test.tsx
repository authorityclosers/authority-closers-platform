/**
 * What waits for a yes, and answers from a file: a topic is approved whole only
 * once its list is open, a yes names the words that were seen, a file shows
 * what it brings before anything is kept, and without the training none of it
 * is there. Made-up answers only.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { Over, Stamp } from "./brain-last-day";
import { FromFile, YesDoors, YesList } from "./brain-yes";
import type { Review, Waiting } from "./founders-brain-client";
import { dayOfTime } from "./practice/say";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const card = (key: string, more: Partial<Waiting> = {}): Waiting => ({
  key,
  kind: "own",
  topic: "Price",
  question: `What is ${key}?`,
  answer: `Fictional ${key}`,
  owner_only: false,
  last_day: null,
  by: "Bela",
  file: false,
  at: "2026-12-26T08:00:00Z",
  seen: `seen-${key}`,
  live: false,
  old: null,
  ...more,
});

let host: HTMLDivElement;
let root: Root;
let review: Review;
let sent: { path: string; body: unknown }[];

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  sent = [];
  review = {
    items: [
      card("a", {
        old: {
          answer: "Fictional old words",
          owner_only: false,
          last_day: null,
          ended: false,
        },
      }),
      card("b", { owner_only: true }),
      card("c", { topic: "Dates" }),
    ],
    approves: true,
    approvers: [{ id: "adm", name: "Bela", on: false }],
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).replace("/v1/sales-xray/founders-brain", "");
      if (init?.method)
        sent.push({
          path,
          body: init.body instanceof File ? "file" : JSON.parse(`${init.body}`),
        });
      if (path.startsWith("/file/look"))
        return new Response(
          JSON.stringify({
            new: [card("n")],
            changed: [{ ...card("a"), old: "Fictional old words" }],
            same: 3,
            stays: 1,
            unread: [{ line: 4, why: "The answer is empty." }],
          }),
        );
      return new Response(JSON.stringify(review));
    }),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const text = () => host.textContent ?? "";
const buttons = () => [...host.querySelectorAll("button")];
const tap = (words: string) =>
  act(async () => {
    const button = buttons().find((one) => one.textContent?.includes(words));
    expect(button, words).toBeTruthy();
    button!.click();
    await new Promise((done) => setTimeout(done, 5));
  });
const list = () =>
  act(async () => root.render(<YesList owner onChanged={() => {}} />));

it("approves a whole topic only after its list was opened", async () => {
  await list();
  expect(text()).toContain("3 answers wait for a yes");
  expect(text()).not.toContain("Approve all");
  expect(text()).not.toContain("Fictional a");
  await tap("Price");
  expect(text()).toContain("Fictional old words");
  expect(text()).toContain("Fictional a");
  await tap("Approve all 2 in this topic");
  // The words that were seen, and nothing of the other topic.
  expect(sent).toEqual([
    {
      path: "/review/approve",
      body: {
        items: [
          { key: "a", seen: "seen-a" },
          { key: "b", seen: "seen-b" },
        ],
      },
    },
  ]);
});

it("changes the words with the yes, and leaves out on the second tap", async () => {
  await list();
  await tap("Dates");
  await tap("Leave out");
  expect(sent).toEqual([]);
  await tap("Yes, leave out");
  expect(sent.pop()).toEqual({
    path: "/review/leave",
    body: { key: "c", seen: "seen-c" },
  });
  await tap("Change");
  await tap("Approve this");
  expect(sent.pop()).toEqual({
    path: "/review/approve",
    body: {
      items: [{ key: "c", seen: "seen-c" }],
      change: {
        question: "What is c?",
        answer: "Fictional c",
        owner_only: false,
        last_day: null,
      },
    },
  });
});

it("lets the owner pick who else may say yes", async () => {
  await list();
  await tap("Their answers wait for you");
  expect(sent).toEqual([{ path: "/approvers", body: { people: ["adm"] } }]);
});

it("shows an admin what waits without a way to approve it", async () => {
  review = { ...review, approves: false };
  await act(async () =>
    root.render(<YesList owner={false} onChanged={() => {}} />),
  );
  await tap("Price");
  expect(text()).toContain("Your owner says yes");
  expect(text()).not.toMatch(/Approve|Leave out|Who else/);
});

it("shows what a file brings before anything is kept", async () => {
  const onKept = vi.fn();
  await act(async () => root.render(<FromFile onKept={onKept} />));
  const field = host.querySelector<HTMLInputElement>("input[type=file]")!;
  Object.defineProperty(field, "files", {
    value: [new File(["x"], "made up.csv")],
  });
  await act(async () => {
    field.dispatchEvent(new Event("change", { bubbles: true }));
    await new Promise((done) => setTimeout(done, 5));
  });
  expect(sent.map(({ path }) => path)).toEqual([
    "/file/look?name=made%20up.csv",
  ]);
  for (const words of ["New", "Changed", "Same as now", "Could not be read"])
    expect(text()).toContain(words);
  expect(text()).toContain("Line 4");
  expect(onKept).not.toHaveBeenCalled();
  await tap("Keep as drafts");
  expect(sent.at(-1)?.path).toBe("/file/keep?name=made%20up.csv");
  expect(onKept).toHaveBeenCalledOnce();
});

it("has only the training's own door while it is off", async () => {
  const doors = { onYes: vi.fn(), onFile: vi.fn(), onTrain: vi.fn() };
  await act(async () => root.render(<YesDoors yes={null} {...doors} />));
  expect(buttons().map((one) => one.textContent)).toEqual([
    "Train new sellers",
  ]);
});

it("says who approved an answer, when, and when it ends", async () => {
  await act(async () =>
    root.render(
      <Stamp
        fact={{
          by: "Asha",
          // Half past midnight on the 27th in India.
          at: "2026-12-26T19:00:00Z",
          last_day: "2027-01-03",
          ended: false,
          seen: "s",
          draft: false,
        }}
      />,
    ),
  );
  expect(text()).toBe("Approved by Asha, 27 Dec 2026Until 3 Jan 2027");
  const now = Date.parse("2026-12-26T20:00:00Z");
  expect(dayOfTime("2026-12-26T19:00:00Z", now)).toBe("today");
});

it("says that an answer ended where the training is off again", async () => {
  await act(async () => root.render(<Over day="2027-01-03" />));
  expect(text()).toBe(
    "Ended on 3 Jan 2027. Nobody gets it now.Save it again to bring it back.",
  );
  await act(async () => root.render(<Over day={undefined} />));
  expect(text()).toBe("");
});

it("shows both prices, and the newer one waits for a look at the two", async () => {
  const other = {
    key: "own:old",
    seen: "seen-old",
    question: "What does a lamp cost?",
    answer: "Fictional ₹199",
    by: "Asha",
    at: "2026-12-20T08:00:00Z",
  };
  review = {
    ...review,
    items: [card("a", { answer: "Fictional ₹179", beside: [other] })],
  };
  await act(async () =>
    root.render(<YesList owner onChanged={() => undefined} />),
  );
  expect(host.textContent).toContain("Fictional ₹179");
  expect(host.textContent).toContain("Fictional ₹199");
  const tap = async (name: string) => {
    const button = [...host.querySelectorAll("button")].find(
      (one) => one.textContent?.trim() === name,
    );
    expect(button, name).toBeDefined();
    await act(async () => button!.click());
  };
  expect(host.textContent).not.toContain("Approve");
  await tap("Both are right");
  expect(sent.at(-1)).toMatchObject({
    path: "/review/approve",
    body: { items: [{ key: "a", seen: "seen-a" }], both: true },
  });
  await tap("Put this one away");
  await tap("Yes, put it away");
  expect(sent.at(-1)).toEqual({
    path: "/review/leave",
    body: { key: "own:old", seen: "seen-old" },
  });
});
