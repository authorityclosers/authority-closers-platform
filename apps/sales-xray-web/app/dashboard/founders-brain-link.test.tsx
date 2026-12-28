import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

import {
  keepBrain,
  markSeen,
  parseKept,
  readKept,
} from "../ask-dipak/brain-kept";
import { WorkspaceAccessContext } from "../workspace-access";
import { FoundersBrainLink, FoundersBrainOutline } from "./founders-brain-link";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const brain = (answered: number, extra: Record<string, unknown> = {}) => ({
  enabled: true as const,
  can_edit: true,
  title: "The First Seven Days in Sales",
  framing: "",
  per_sitting: 5,
  days: [],
  questions: ["How did the company begin?", "Who should we never sell to?"].map(
    (text, index) => ({
      id: `q${index + 1}`,
      number: index + 1,
      day: 1,
      part: "The company",
      intro: null,
      topic: "Company",
      text,
      answer: null,
      skipped: false,
    }),
  ),
  next: "q2",
  answered,
  total: 171,
  ...extra,
});

let root: Root;
let host: HTMLDivElement;
let answer: (body: unknown, status?: number) => Promise<void>;

beforeEach(() => {
  window.localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.stubGlobal(
    "fetch",
    vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          answer = (body, status = 200) =>
            act(async () => {
              resolve(new Response(JSON.stringify(body), { status }));
              await new Promise((done) => setTimeout(done, 0));
            });
        }),
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const draw = (drawn: boolean, tenantId = "t") =>
  act(async () =>
    root.render(
      <WorkspaceAccessContext.Provider
        value={{
          status: "ready" as never,
          authenticated: true,
          context: { personId: "p", sessionId: "s", tenantId },
          retry: () => {},
        }}
      >
        <FoundersBrainLink drawn={drawn} />
      </WorkspaceAccessContext.Provider>,
    ),
  );
const link = () => host.querySelector("a");

it("stands from the first frame, then asks today's one question and opens it", async () => {
  keepBrain("t:p", brain(12));
  await draw(true);
  expect(link()?.textContent).toBe("Answer");
  await answer(brain(14));
  expect(link()?.textContent).toBe("Who should we never sell to?Answer");
  expect(link()?.getAttribute("href")).toBe(
    "/ask-dipak?view=brain&ask=today&from=home",
  );
});

it("puts what the team waits for before the guide's question", async () => {
  await draw(false);
  await answer(
    brain(3, {
      asks: {
        waiting: [
          {
            id: "a1",
            question: "Can I give EMI on ten chairs?",
            also: [],
            who: ["Rohan Kulkarni", "Isha Mehta"],
            people: 2,
            times: 3,
            asked_at: "2026-12-25T06:00:00Z",
            only_them: false,
          },
        ],
        answered: [],
      },
    }),
  );
  expect(link()?.textContent).toContain(
    "Rohan and Isha: Can I give EMI on ten chairs?",
  );
  expect(link()?.getAttribute("href")).toBe(
    "/ask-dipak?view=brain&ask=asks&from=home",
  );
});

it("stays when the read fails", async () => {
  keepBrain("t:p", brain(12));
  await draw(true);
  await answer({ detail: "Down" }, 503);
  expect(link()?.textContent).toBe("Answer");
});

it("the first time, shows if it is back before Home has drawn", async () => {
  await draw(false);
  expect(link()).toBeNull();
  await answer(brain(3));
  expect(link()?.textContent).toContain("Who should we never sell to?");
  await draw(true);
  expect(link()).not.toBeNull();
});

it("the first time, never pushes a Home already drawn: it waits for the next", async () => {
  await draw(false);
  await draw(true);
  await answer(brain(3));
  expect(link()).toBeNull();
  // Anything that draws Home again does not bring it in halfway.
  await draw(true);
  expect(link()).toBeNull();
  await act(async () => root.render(null));
  await draw(true);
  expect(link()).not.toBeNull();
});

it("takes what is new once every question has its answer", async () => {
  await draw(false);
  await answer(brain(171, { next: null }));
  expect(link()?.textContent).toBe(
    "What is new that your team should know?Say it",
  );
  expect(link()?.getAttribute("href")).toBe(
    "/ask-dipak?view=brain&ask=new&from=home",
  );
  await act(async () => root.render(<FoundersBrainOutline />));
  expect(host.childElementCount).toBe(1);
});

it.each([
  ["it is off", { enabled: false }],
  ["they may not answer", brain(3, { can_edit: false })],
])("goes, and is forgotten, when %s", async (_why, body) => {
  keepBrain("t:p", brain(12));
  await draw(true);
  await answer(body);
  expect(link()).toBeNull();
  expect(readKept()).toBeNull();
});

it("never shows one workspace's count in another", async () => {
  keepBrain("t:p", brain(12));
  await draw(true, "other");
  expect(link()).toBeNull();
  await answer({ enabled: false });
  // The other workspace's answer leaves this one's count alone.
  expect(parseKept(readKept())?.answered).toBe(12);
});

it("holds its place in Home's outline only where it was there before", async () => {
  await act(async () => root.render(<FoundersBrainOutline />));
  expect(host.childElementCount).toBe(0);
  await act(async () => root.render(null));
  keepBrain("t:p", brain(12));
  await act(async () => root.render(<FoundersBrainOutline />));
  expect(host.childElementCount).toBe(1);
  // No words or counts before the page knows who is looking.
  expect(host.textContent).toBe("");
});

/** The same brain for someone who only reads it. */
const answered = (at: string | null) => {
  const made = brain(1, { can_edit: false });
  return {
    ...made,
    questions: made.questions.map((question, index) =>
      index === 1 && at
        ? { ...question, answer: "Fictional answer", answered_at: at }
        : question,
    ),
  };
};

it("shows a seller an answer they have not read, until they open the answers", async () => {
  await draw(false);
  await answer(answered("2026-12-20T10:00:00Z"));
  expect(link()?.textContent).toBe(
    "New answer: Who should we never sell to?Read",
  );
  expect(link()?.getAttribute("href")).toBe("/ask-dipak?view=brain&from=home");
  // The next opening keeps its place from the first frame.
  await act(async () => root.render(null));
  await draw(true);
  expect(link()?.textContent).toBe("Read");
  // Opened: nothing is new any more.
  markSeen("t:p", Date.parse("2026-12-21T10:00:00Z"));
  await act(async () => root.render(null));
  await draw(true);
  expect(link()).toBeNull();
  await act(async () => root.render(<FoundersBrainOutline />));
  expect(host.childElementCount).toBe(0);
});

it("shows a seller nothing while no question has its answer", async () => {
  await draw(false);
  await answer(answered(null));
  expect(link()).toBeNull();
});

const learning = (training: Record<string, unknown>) =>
  brain(1, {
    can_edit: false,
    training: {
      state: "learning",
      may_call: false,
      day: 2,
      title: "Made-up day",
      changed: 0,
      ...training,
    },
  });

it("leads a new seller to their own day, and keeps nothing of it but who", async () => {
  await draw(false);
  await answer(learning({}));
  expect(link()?.textContent).toBe("Day 2: Made-up dayLearn");
  expect(link()?.getAttribute("href")).toBe("/ask-dipak?view=train&from=home");
  expect(window.localStorage.getItem("sx:seller-path")).toBe("t:p");
  await act(async () => root.render(<FoundersBrainOutline />));
  expect(host.childElementCount).toBe(1);
  expect(host.textContent).toBe("");
});

it("tells a seller who is ready only of an answer that changed", async () => {
  window.localStorage.setItem("sx:seller-path", "t:p");
  await draw(false);
  await answer(learning({ state: "ready", changed: 1 }));
  expect(link()?.textContent).toBe("One answer changedLearn");
  await act(async () => root.render(null));
  await draw(false);
  await answer(learning({ state: "ready" }));
  expect(link()).toBeNull();
  expect(window.localStorage.getItem("sx:seller-path")).toBeNull();
});
