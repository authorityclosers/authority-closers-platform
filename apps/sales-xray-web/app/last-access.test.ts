// @vitest-environment happy-dom
import { beforeEach, expect, it } from "vitest";

import {
  forgetAccess,
  keptAccess,
  LAST_ACCESS_FOR_MS,
  openingAccess,
  openingAnswered,
  rememberAccess,
  startAgainForTests,
} from "./last-access";

// v1.96 device polish, lane P: on a 502 Leads swapped shells; the app keeps
// the frame it last confirmed instead, and forgets it on sign-out.
beforeEach(() => {
  localStorage.clear();
  startAgainForTests();
});

const choices = {
  selected_tenant_id: "t1",
  workspaces: [{ tenant_id: "t1" }],
};

it("keeps the confirmed workspace on this device, and forgets it", () => {
  expect(keptAccess()).toBeNull();
  rememberAccess({ selected_tenant_id: null, workspaces: [] });
  expect(keptAccess()).toBeNull();
  rememberAccess(choices);
  expect(keptAccess()).toEqual(choices);
  forgetAccess();
  expect(keptAccess()).toBeNull();
  localStorage.setItem("sx.last-access", "{not json");
  expect(keptAccess()).toBeNull();
});

it("clears what another person typed here once someone else is confirmed", () => {
  localStorage.setItem("sx-draft:note", "typed by the first");
  rememberAccess({ ...choices, person_id: "first" });
  rememberAccess({ ...choices, person_id: "first" });
  expect(localStorage.getItem("sx-draft:note")).toBe("typed by the first");
  rememberAccess({ ...choices, person_id: "second" });
  expect(localStorage.getItem("sx-draft:note")).toBeNull();
});

it("waits for the check when nothing was confirmed for a day", () => {
  const now = Date.now();
  rememberAccess(choices, now - LAST_ACCESS_FOR_MS + 1_000);
  expect(keptAccess(now)).toEqual(choices);
  rememberAccess(choices, now - LAST_ACCESS_FOR_MS);
  expect(keptAccess(now)).toBeNull();
});

it("opens a start of the app on it once, until the check answers", () => {
  rememberAccess(choices);
  startAgainForTests();
  const opened = openingAccess();
  expect(opened).toEqual(choices);
  expect(openingAccess()).toBe(opened);
  openingAnswered();
  expect(openingAccess()).toBeNull();
  // A log out leaves nothing for the next start.
  forgetAccess();
  startAgainForTests();
  expect(openingAccess()).toBeNull();
});
