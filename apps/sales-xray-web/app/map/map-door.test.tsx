// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const access = vi.hoisted(() => ({ kind: "organisation" }));
vi.mock("../workspace-access", () => ({
  useWorkspaceAccess: () => ({
    authenticated: true,
    status: "ready",
    context: { personId: "p1", tenantId: "t1" },
    workspaces: [{ tenant_id: "t1", kind: access.kind, role: "owner" }],
  }),
}));

import { heardPlaces, useMapDoor } from "./map-door";

let box: HTMLDivElement;
let root: Root;
let sent: string[];
let places: boolean | null;
let day = 0;

/** The side list, the menu and Results, each with the same question. */
function Rows() {
  return (
    <>
      {useMapDoor() ? <a href="#side">Map</a> : null}
      <Menu />
    </>
  );
}
function Menu() {
  return useMapDoor() ? <a href="#menu">Map</a> : null;
}
const open = async (ms = 0) => {
  act(() => root.unmount());
  root = createRoot(box);
  await act(async () => root.render(<Rows />));
  await act(async () => vi.advanceTimersByTimeAsync(ms));
  // The read's own file comes when it is asked for.
  await act(async () => vi.dynamicImportSettled());
};
const rows = () => box.querySelectorAll("a").length;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers();
  // Each test on a day of its own: what was asked before is long ago.
  vi.setSystemTime(Date.UTC(2026, 11, 1 + 3 * day++));
  localStorage.clear();
  access.kind = "organisation";
  sent = [];
  places = false;
  vi.stubGlobal("fetch", async (url: string | URL) => {
    sent.push(String(url));
    return places === null
      ? new Response("{}", { status: 503 })
      : Response.json({ places });
  });
  box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
});
afterEach(() => {
  act(() => root.unmount());
  box.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("shows a new company no row, and asks once for all of them", async () => {
  await open(9000);
  expect(sent).toEqual(["/v1/lead-desk/map/door"]);
  expect(rows()).toBe(0);
  // Opened again at once: known. Later its first leads may be there.
  await open(9000);
  expect(sent).toHaveLength(1);
  places = true;
  await act(async () => vi.advanceTimersByTimeAsync(11 * 60_000));
  await open(9000);
  expect(sent).toHaveLength(2);
  expect(rows()).toBe(2);
});

it("stands from the first frame where the map has places", async () => {
  heardPlaces("t1:p1", true);
  await open();
  expect(rows()).toBe(2);
  await act(async () => vi.advanceTimersByTimeAsync(60_000));
  expect(sent).toEqual([]);
});

it("keeps what it knew when the read fails", async () => {
  heardPlaces("t1:p1", true);
  await act(async () => vi.advanceTimersByTimeAsync(25 * 3_600_000));
  places = null;
  await open(9000);
  expect(sent).toHaveLength(1);
  expect(rows()).toBe(2);
});

it("asks nothing in a workspace of one's own", async () => {
  access.kind = "personal";
  await open(9000);
  expect(sent).toEqual([]);
  expect(rows()).toBe(0);
});
