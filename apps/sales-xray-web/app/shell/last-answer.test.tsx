import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";

import { WorkspaceAccessContext } from "../workspace-access";
import { identityOf } from "../calls-cache";
import {
  keepData,
  keptNow,
  setKeptStoreForTests,
  type KeptStore,
} from "./kept-data";
import { useLastAnswer, type LastAnswer } from "./last-answer";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const ASHA = {
  personId: "asha",
  sessionId: "s1",
  tenantId: "demo-homes",
  role: "owner",
};
type Page = { items: string[] };
const isPage = (value: unknown) =>
  (value as Page).items.every((item) => typeof item === "string");

const empty: KeptStore = {
  all: async () => [],
  put: async () => undefined,
  drop: async () => undefined,
  clear: async () => undefined,
};
let root: Root;
let host: HTMLDivElement;
let kept: LastAnswer<Page>;
const Screen = ({ name }: { name: string | null }) => {
  const answer = useLastAnswer<Page>(name, isPage);
  useEffect(() => {
    kept = answer;
  });
  return <p>{answer.last?.items.join(" ") ?? "outline"}</p>;
};
const open = (who: typeof ASHA | null, name: string | null = "notes") =>
  act(async () =>
    root.render(
      <WorkspaceAccessContext.Provider
        value={{
          status: "ready",
          authenticated: true,
          context: who,
          retry: () => undefined,
        }}
      >
        <Screen name={name} />
      </WorkspaceAccessContext.Provider>,
    ),
  );

beforeEach(() => {
  setKeptStoreForTests(empty);
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  setKeptStoreForTests(null);
});

it("opens with the last answer, and stays on it until the screen has its own", async () => {
  keepData(identityOf(ASHA), "notes", { items: ["first"] });
  await open(ASHA);
  expect(host.textContent).toBe("first");
  await act(async () => kept.keep({ items: ["second"] }));
  expect(host.textContent).toBe("first");
  await act(async () => root.render(null));
  await open(ASHA);
  expect(host.textContent).toBe("second");
});

it("holds a customer's words and the team back until the server has said who is here", async () => {
  const at = (name: string, confirmed: boolean) =>
    act(async () =>
      root.render(
        <WorkspaceAccessContext.Provider
          value={{
            status: "ready",
            authenticated: true,
            context: ASHA,
            confirmed,
            retry: () => undefined,
          }}
        >
          <Screen name={name} />
        </WorkspaceAccessContext.Provider>,
      ),
    );
  for (const name of [
    "chats:all:",
    "chat:lead-1",
    "notes",
    "settings:organisation",
    "settings:members",
    "settings:activity",
  ]) {
    keepData(identityOf(ASHA), name, { items: ["kept"] });
    await at(name, false);
    expect(host.textContent, name).toBe("outline");
    // Said: it stands at once, with no read of its own.
    await at(name, true);
    expect(host.textContent, name).toBe("kept");
    await act(async () => root.render(null));
  }
  // Numbers and lists open at once, as they do today.
  for (const name of ["growth:7", "results:calls", "alerts:late"]) {
    keepData(identityOf(ASHA), name, { items: ["kept"] });
    await at(name, false);
    expect(host.textContent, name).toBe("kept");
  }
});

it("says when the last answer was read", async () => {
  keepData(identityOf(ASHA), "notes", { items: ["first"] }, Date.now() - 5_000);
  await open(ASHA);
  expect(Date.now() - kept.at!).toBeGreaterThanOrEqual(5_000);
  await act(async () => kept.refused({ status: 403 }));
  expect(kept.at).toBeNull();
});

it("opens nobody else's, nor the same person's in another role", async () => {
  keepData(identityOf(ASHA), "notes", { items: ["first"] });
  for (const other of [
    { ...ASHA, personId: "ravi" },
    { ...ASHA, tenantId: "demo-motors" },
    { ...ASHA, role: "member" },
    null,
  ]) {
    await open(other);
    expect(host.textContent).toBe("outline");
  }
});

it("lets go of what it cannot draw", async () => {
  for (const damaged of [{ items: [3] }, { rows: [] }, "words"]) {
    keepData(identityOf(ASHA), "notes", damaged);
    await open(ASHA);
    expect(host.textContent).toBe("outline");
    expect(keptNow(identityOf(ASHA), "notes")).toBeNull();
    await act(async () => root.render(null));
  }
});

it("keeps nothing under no name", async () => {
  await open(ASHA, null);
  await act(async () => kept.keep({ items: ["found"] }));
  expect(kept.owner).toBeNull();
  expect(host.textContent).toBe("outline");
  expect(kept.refused({ status: 403 })).toBe(false);
});

it("takes it off the screen once it is refused, never on a bad line", async () => {
  keepData(identityOf(ASHA), "notes", { items: ["first"] });
  await open(ASHA);
  await act(async () => void kept.refused({ status: 503 }));
  expect(host.textContent).toBe("first");
  await act(async () => void kept.refused({ status: 403 }));
  expect(host.textContent).toBe("outline");
  expect(keptNow(identityOf(ASHA), "notes")).toBeNull();
});
