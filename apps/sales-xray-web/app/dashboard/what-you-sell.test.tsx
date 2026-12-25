import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

import { WorkspaceAccessContext } from "../workspace-access";
import { WhatYouSell, WhatYouSellOutline } from "./what-you-sell";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const START = { show: true, kind: "start", ask: "What do you sell?" };
const NONE = { show: false, kind: null, ask: null };

let root: Root;
let host: HTMLDivElement;
let asked: string[];
let answer: (body: unknown, status?: number) => Promise<void>;

beforeEach(() => {
  window.localStorage.clear();
  asked = [];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.stubGlobal(
    "fetch",
    vi.fn((path: string, init?: RequestInit) => {
      // With nothing to ask here, Home asks for the AI's own card.
      if (path.includes("/ai-replies/training/card"))
        return Promise.resolve(new Response(JSON.stringify(NONE)));
      asked.push(`${init?.method} ${path.split("/company-profile")[1]}`);
      return new Promise<Response>((resolve) => {
        answer = (body, status = 200) =>
          act(async () => {
            resolve(new Response(JSON.stringify(body), { status }));
            await new Promise((done) => setTimeout(done, 0));
          });
      });
    }),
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
        <WhatYouSell drawn={drawn}>
          <i>the other question</i>
        </WhatYouSell>
      </WorkspaceAccessContext.Provider>,
    ),
  );
const link = () => host.querySelector("a");
const other = () => host.querySelector("i");
/** One opening of Home that has heard `card`. */
async function visit(card: unknown) {
  await draw(false);
  await answer(card);
  await act(async () => root.render(null));
}

it("asks over the other question, which never waits for it, and opens the flow", async () => {
  await draw(false);
  expect(link()).toBeNull();
  expect(other()).not.toBeNull();
  await answer(START);
  expect(link()?.textContent).toBe("What do you sell?");
  expect(link()?.getAttribute("href")).toBe("/welcome?sell=1");
  expect(other()).not.toBeNull();
});

it("never pushes a Home already drawn: it waits for the next opening", async () => {
  await draw(true);
  await answer(START);
  expect(link()).toBeNull();
  await act(async () => root.render(null));
  await draw(true);
  expect(link()).not.toBeNull();
});

it("shows nobody else anything, and forgets what is answered", async () => {
  await visit(START);
  await visit(NONE);
  await draw(true);
  expect(link()).toBeNull();
  expect(other()).not.toBeNull();
});

it("belongs to one person in one company", async () => {
  await visit(START);
  await draw(true, "another");
  expect(link()).toBeNull();
});

it("stays when its read fails", async () => {
  await visit(START);
  await draw(true);
  await answer({ detail: "Down" }, 503);
  expect(link()).not.toBeNull();
});

it("goes away at once with Later, and tells the server", async () => {
  await visit(START);
  await draw(true);
  await answer(START);
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="Later"]')!.click(),
  );
  expect(link()).toBeNull();
  expect(other()).not.toBeNull();
  expect(asked.at(-1)).toBe("POST /card/later");
});

it("waits a week after Later here, also where the server keeps only the owner's", async () => {
  await visit(START);
  await draw(true);
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="Later"]')!.click(),
  );
  await act(async () => root.render(null));
  await visit(START);
  await draw(true);
  expect(link()).toBeNull();
});

it("is not in the phone apps yet, and asks nothing there", async () => {
  vi.stubGlobal("SXPhone", {});
  await draw(false);
  expect(asked).toEqual([]);
  expect(other()).not.toBeNull();
});

it("has its place kept in Home's outline", async () => {
  await visit(START);
  await act(async () =>
    root.render(
      <WhatYouSellOutline>
        <i>the other place</i>
      </WhatYouSellOutline>,
    ),
  );
  expect(other()).not.toBeNull();
  expect(host.querySelector("div div")).not.toBeNull();
});

it("draws only its hidden place on the server, where there is no window", () => {
  const page = (
    <WorkspaceAccessContext.Provider
      value={{
        status: "ready" as never,
        authenticated: true,
        context: { personId: "p", sessionId: "s", tenantId: "t" },
        retry: () => {},
      }}
    >
      <WhatYouSell drawn={false}>
        <i>the other question</i>
      </WhatYouSell>
    </WorkspaceAccessContext.Provider>
  );
  vi.stubGlobal("window", undefined);
  const drawn = renderToString(page);
  vi.unstubAllGlobals();
  expect(drawn).toMatch(/^<div class="[^"]*asks[^"]*"><div/);
  expect(drawn.replace(/<[^>]+>/g, "")).toBe("");
});
