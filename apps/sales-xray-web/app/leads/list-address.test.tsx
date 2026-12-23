// @vitest-environment happy-dom
/**
 * A list picked with a sheet open: the page's own entry says it once the sheet
 * has closed, with Back or with its button, and Back takes no extra step.
 */
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";

import { OVERLAY_DEPTH_KEY } from "../ui/back-close";
import { listWords, onOverlayEntry, useListAddress } from "./list-address";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
type Address = ReturnType<typeof useListAddress>;
const address = {} as Address;
function Page({ here, give }: { here: string; give: (of: Address) => void }) {
  const mine = useListAddress(here);
  useEffect(() => give(mine));
  return null;
}
const show = (here: string) =>
  act(async () =>
    root.render(
      <Page here={here} give={(mine) => void Object.assign(address, mine)} />,
    ),
  );

const at = () => `${window.location.pathname}${window.location.search}`;
/** An entry of the browser's history comes on screen: Back, or Forward. */
const step = async (state: object | null, url: string) => {
  window.history.replaceState(state, "", url);
  window.dispatchEvent(new PopStateEvent("popstate", { state }));
  await act(async () => new Promise((done) => setTimeout(done, 5)));
};
const SHEET = { [OVERLAY_DEPTH_KEY]: 1 };

beforeEach(() => {
  window.history.replaceState(null, "", "/leads?view=follow_ups");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("tells a list's words from a lead, an import and the rest", () => {
  expect(listWords("")).toBe("");
  expect(listWords("lead=1&import=file&nudge=1&app=1&ui=calm&add=1")).toBe("");
  expect(listWords("?q=asha&lead=1&view=all")).toBe("q=asha&view=all");
});

it("writes the address at once when nothing is open over the page", async () => {
  await show("view=follow_ups");
  address.write("/leads?view=all");
  expect(at()).toBe("/leads?view=all");
  expect(address.waits()).toBe(false);
});

it("keeps what was picked in a sheet when the sheet closes", async () => {
  await show("view=follow_ups");
  window.history.replaceState(SHEET, "", "/leads?view=follow_ups");
  address.write("/leads?view=follow_ups&source=manual");
  // The sheet's entry keeps its mark, so closing it is still one step.
  expect(onOverlayEntry()).toBe(true);
  expect(at()).toBe("/leads?view=follow_ups&source=manual");
  expect(address.waits()).toBe(true);
  // One sheet over another closes first.
  await step(SHEET, "/leads?view=follow_ups");
  expect(address.waits()).toBe(true);
  await step(null, "/leads?view=follow_ups");
  expect(at()).toBe("/leads?view=follow_ups&source=manual");
  expect(address.waits()).toBe(false);
  // Once: a later Back shows its own entry.
  await step(null, "/leads?view=all");
  expect(at()).toBe("/leads?view=all");
});

it("leaves an open lead in the address of its own entry", async () => {
  await show("");
  window.history.replaceState(SHEET, "", "/leads?lead=7");
  address.write("/leads?view=all");
  expect(at()).toBe("/leads?view=all&lead=7");
  await step(null, "/leads");
  expect(at()).toBe("/leads?view=all");
});

it("never writes over another page or another list", async () => {
  await show("view=follow_ups");
  window.history.replaceState(SHEET, "", "/leads?view=follow_ups");
  address.write("/leads?view=follow_ups&source=manual");
  await step(null, "/dashboard");
  expect(at()).toBe("/dashboard");
  window.history.replaceState(SHEET, "", "/leads?view=follow_ups");
  address.write("/leads?view=follow_ups&source=manual");
  await step(null, "/leads?view=all");
  expect(at()).toBe("/leads?view=all");
});
