// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { setKeptStoreForTests } from "../shell/kept-data";
import { WorkspaceAccessContext } from "../workspace-access";
import { forgetMemberPhotosForTests, MemberFace } from "./member-photos";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const mira = "00000000-0000-4000-8000-000000000001";
const ravi = "00000000-0000-4000-8000-000000000002";
const photo = `/v1/people/${mira}/photo?v=0a1b2c3d`;

let host: HTMLDivElement;
let root: Root;
let asked: string[];
let answer: () => Response;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  asked = [];
  answer = () => Response.json({ photos: { [mira]: photo } });
  setKeptStoreForTests({
    all: async () => [],
    put: async () => undefined,
    drop: async () => undefined,
    clear: async () => undefined,
  });
  forgetMemberPhotosForTests();
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    asked.push(String(input));
    return answer();
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const show = async () => {
  await act(async () =>
    root.render(
      <WorkspaceAccessContext.Provider
        value={{
          status: "ready",
          authenticated: true,
          context: { personId: mira, sessionId: "s", tenantId: "t" },
          workspaces: [],
          retry: () => {},
        }}
      >
        <MemberFace id={mira} name="Mira Joshi" />
        <MemberFace id={ravi} name="Ravi Menon" />
      </WorkspaceAccessContext.Provider>,
    ),
  );
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};
const pictures = () =>
  [...host.querySelectorAll("img")].map((image) => image.getAttribute("src"));

it("shows each person's photo, asked once for all faces, and initials for the rest", async () => {
  await show();
  expect(asked).toHaveLength(1);
  expect(pictures()).toEqual([photo]);
  expect(host.textContent).toBe("MJRM");
});

it("keeps the last photos while they are read again, and when that fails", async () => {
  await show();
  await act(async () => root.unmount());
  root = createRoot(host);
  forgetMemberPhotosForTests();
  answer = () => new Response("{}", { status: 503 });
  await show();
  expect(asked).toHaveLength(2);
  expect(pictures()).toEqual([photo]);
});
