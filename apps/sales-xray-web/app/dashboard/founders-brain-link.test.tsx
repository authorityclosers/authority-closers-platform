import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
const wide = vi.hoisted(() => ({ desk: false }));
vi.mock("../ui/desk", () => ({ useDesk: () => wide.desk }));

import { keepBrain, parseKept, readKept } from "../ask-dipak/brain-kept";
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
  questions: [],
  next: "q1",
  answered,
  total: 171,
  ...extra,
});

let root: Root;
let host: HTMLDivElement;
let answer: (body: unknown, status?: number) => Promise<void>;

beforeEach(() => {
  window.localStorage.clear();
  wide.desk = false;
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

it("draws the last count at once, then the new one in the same place", async () => {
  keepBrain("t:p", brain(12));
  await draw(true);
  expect(link()?.textContent).toBe("Founders Brain12 of 171 answered");
  expect(link()?.getAttribute("href")).toBe("/ask-dipak?view=brain&from=home");
  await answer(brain(14));
  expect(link()?.textContent).toContain("14 of 171 answered");
});

it("keeps the last count when the read fails", async () => {
  keepBrain("t:p", brain(12));
  await draw(true);
  await answer({ detail: "Down" }, 503);
  expect(link()?.textContent).toContain("12 of 171 answered");
});

it("the first time, shows if it is back before Home has drawn", async () => {
  await draw(false);
  expect(link()).toBeNull();
  await answer(brain(3));
  expect(link()?.textContent).toContain("3 of 171 answered");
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
  expect(link()?.textContent).toContain("3 of 171 answered");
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

it("reads and draws nothing on a computer", async () => {
  wide.desk = true;
  keepBrain("t:p", brain(12));
  await draw(true);
  expect(link()).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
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
