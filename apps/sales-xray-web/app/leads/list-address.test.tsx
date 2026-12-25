// @vitest-environment happy-dom
/**
 * A list picked with a sheet or a lead open: every entry under it says the pick
 * once a close lands there, Back takes no extra step, and no other entry gets it.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";

import { OVERLAY_DEPTH_KEY } from "../ui/back-close";
import {
  listAddressWaits,
  listWords,
  onOverlayEntry,
  pickFollows,
  useListAddress,
  writeListAddress,
} from "./list-address";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
function Page() {
  useListAddress(window.location.search);
  return null;
}
/** The page draws: as it opens, and whenever the router brings an address. */
const draw = () => act(async () => root.render(<Page />));

const at = () => `${window.location.pathname}${window.location.search}`;

/** The browser's history, as far as the page and its sheets use it. */
let under: { state: unknown; url: string }[] = [];
const enter = (state: unknown, url: string) => {
  under.push({ state: window.history.state, url: at() });
  window.history.replaceState(state, "", url);
};
/** A sheet or a lead opens on a copy of the entry under it (back-close.ts). */
const open = (url = at()) => {
  const state = (window.history.state ?? {}) as Record<string, number>;
  const depth = (state[OVERLAY_DEPTH_KEY] ?? 0) + 1;
  enter({ ...state, [OVERLAY_DEPTH_KEY]: depth }, url);
};
/** A link: an entry with nothing of the last one. */
const follow = async (url: string) => {
  enter(null, url);
  await draw();
};
/** Back, or a sheet's own close. */
const back = async () => {
  const entry = under.pop()!;
  window.history.replaceState(entry.state, "", entry.url);
  window.dispatchEvent(new PopStateEvent("popstate"));
  await act(async () => new Promise((done) => setTimeout(done, 5)));
};

beforeEach(async () => {
  under = [];
  window.history.replaceState(null, "", "/leads?view=follow_ups");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await draw();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("tells a list's words from a lead, an import and the rest", () => {
  expect(listWords("")).toBe("");
  expect(listWords("lead=1&import=file&nudge=1&app=1&ui=calm&add=1")).toBe("");
  expect(listWords("?q=asha&lead=1&view=all")).toBe("q=asha&view=all");
  expect(listWords("test=none&lead=1")).toBe("test=none");
});

it("writes the address at once when nothing is open over the page", () => {
  writeListAddress("/leads?view=all");
  expect(at()).toBe("/leads?view=all");
  expect(listAddressWaits()).toBe(false);
});

it("keeps what was picked in a sheet when the sheet closes", async () => {
  open();
  writeListAddress("/leads?view=follow_ups&source=manual");
  // The sheet's entry keeps its mark, so closing it is still one step.
  expect(onOverlayEntry()).toBe(true);
  expect(at()).toBe("/leads?view=follow_ups&source=manual");
  expect(listAddressWaits()).toBe(true);
  await back();
  expect(onOverlayEntry()).toBe(false);
  expect(at()).toBe("/leads?view=follow_ups&source=manual");
  expect(listAddressWaits()).toBe(false);
});

it("keeps a filter picked in a sheet over the lead beside the list", async () => {
  open("/leads?view=follow_ups&lead=7");
  open();
  writeListAddress("/leads?view=follow_ups&source=manual");
  expect(at()).toBe("/leads?view=follow_ups&source=manual&lead=7");
  // The sheet closes onto the lead's entry, which says the pick too.
  await back();
  expect(at()).toBe("/leads?view=follow_ups&source=manual&lead=7");
  expect(onOverlayEntry()).toBe(true);
  expect(listAddressWaits()).toBe(true);
  await back();
  expect(at()).toBe("/leads?view=follow_ups&source=manual");
  expect(listAddressWaits()).toBe(false);
});

it("keeps the last tab picked beside a lead, a sheet opened in between", async () => {
  open("/leads?view=follow_ups&lead=7");
  writeListAddress("/leads?view=all");
  open();
  await back();
  expect(at()).toBe("/leads?view=all&lead=7");
  writeListAddress("/leads");
  expect(at()).toBe("/leads?lead=7");
  await back();
  expect(at()).toBe("/leads");
});

it("finds the pick again on the way back from another page, drawn anew", async () => {
  open("/leads?view=follow_ups&lead=7");
  writeListAddress("/leads?view=all");
  await act(async () => root.render(null));
  enter(null, "/analysis/calls/1");
  await back();
  await draw();
  expect(at()).toBe("/leads?view=all&lead=7");
  await back();
  expect(at()).toBe("/leads?view=all");
  expect(listAddressWaits()).toBe(false);
});

it("never gives a pick to another page, or to a new visit to the same list", async () => {
  open("/leads?view=follow_ups&lead=7");
  writeListAddress("/leads?view=all");
  await follow("/dashboard");
  open();
  await back();
  expect(at()).toBe("/dashboard");
  await follow("/leads?view=follow_ups");
  expect(listAddressWaits()).toBe(false);
  open();
  await back();
  expect(at()).toBe("/leads?view=follow_ups");
});

it("keeps a pick on an entry whose name was lost", async () => {
  // A link to the list already open: the router puts a bare entry in its place.
  window.history.replaceState(null, "", "/leads?view=follow_ups");
  open();
  writeListAddress("/leads?view=all");
  await back();
  expect(at()).toBe("/leads?view=all");
  await draw();
  open();
  await back();
  expect(at()).toBe("/leads?view=all");
});

it("knows an address read off an entry that has yet to say the pick", async () => {
  open();
  writeListAddress("/leads?view=all");
  expect(pickFollows("view=all")).toBe(false);
  // The sheet closes, and Chrome's router reads the entry before this list does.
  const entry = under.pop()!;
  window.history.replaceState(entry.state, "", entry.url);
  expect(pickFollows("view=follow_ups")).toBe(true);
  // Another list's address is a wish of its own.
  expect(pickFollows("contact=never&view=to_call")).toBe(false);
  window.dispatchEvent(new PopStateEvent("popstate"));
  expect(at()).toBe("/leads?view=all");
  expect(pickFollows("view=all")).toBe(false);
});

it("keeps a pick where the address ends in a slash, as in the phone apps", async () => {
  await follow("/leads/?view=follow_ups");
  open("/leads/?view=follow_ups&lead=7");
  writeListAddress("/leads?view=all");
  expect(at()).toBe("/leads/?view=all&lead=7");
  await back();
  expect(at()).toBe("/leads/?view=all");
  expect(listAddressWaits()).toBe(false);
});
