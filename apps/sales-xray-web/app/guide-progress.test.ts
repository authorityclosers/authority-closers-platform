import { beforeEach, expect, it, vi } from "vitest";
import { GuideProgressStore, guideProgressKey } from "./guide-progress";
import {
  eligibleGuideSteps,
  FIRST_CALL_GUIDE,
  type GuideDefinition,
} from "./guide-registry";

beforeEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

it("resumes one user's step without sharing dismissal with another user; a closed first-call guide stays closed in later versions", () => {
  const store = new GuideProgressStore("fictional-a", FIRST_CALL_GUIDE);
  store.update({ stepId: "upload", status: "active" });
  expect(
    new GuideProgressStore("fictional-a", FIRST_CALL_GUIDE).getSnapshot()
      .stepId,
  ).toBe("upload");
  store.update({ stepId: "upload", status: "skipped" });
  expect(
    new GuideProgressStore("fictional-a", FIRST_CALL_GUIDE).getSnapshot()
      .status,
  ).toBe("skipped");
  expect(
    new GuideProgressStore("fictional-b", FIRST_CALL_GUIDE).getSnapshot(),
  ).toEqual({ stepId: "welcome", status: "active" });
  expect(
    new GuideProgressStore("fictional-a", {
      ...FIRST_CALL_GUIDE,
      version: "2",
    }).getSnapshot().status,
  ).toBe("skipped");
  // Guides that do not remember "off" (What's new) start fresh per version.
  expect(
    new GuideProgressStore("fictional-a", {
      ...FIRST_CALL_GUIDE,
      rememberOff: false,
      version: "2",
    }).getSnapshot().status,
  ).toBe("active");
  // Turning it back on clears the mark for every version.
  store.update({ stepId: "welcome", status: "active" });
  expect(
    new GuideProgressStore("fictional-a", {
      ...FIRST_CALL_GUIDE,
      version: "2",
    }).getSnapshot().status,
  ).toBe("active");
});

it.each([
  "{broken",
  '{"stepId":"missing","status":"active"}',
  '{"stepId":"welcome","status":"paid"}',
  "null",
])("recovers invalid progress: %s", (raw) => {
  localStorage.setItem(guideProgressKey("fictional-a", FIRST_CALL_GUIDE), raw);
  expect(
    new GuideProgressStore("fictional-a", FIRST_CALL_GUIDE).getSnapshot(),
  ).toEqual({ stepId: "welcome", status: "active" });
});

it("knows whether anything is remembered yet, and remembers a first choice that changes nothing", () => {
  const menu = new GuideProgressStore("fictional-a", FIRST_CALL_GUIDE);
  const page = new GuideProgressStore("fictional-a", FIRST_CALL_GUIDE);
  const listener = vi.fn();
  const unsubscribe = page.subscribe(listener);
  expect(page.isUntouched()).toBe(true);
  // Turned on from the menu while nothing was remembered: the page hears it.
  menu.update({ stepId: "welcome", status: "active" });
  expect(menu.isUntouched()).toBe(false);
  expect(page.isUntouched()).toBe(false);
  expect(listener).toHaveBeenCalledOnce();
  unsubscribe();
  expect(
    new GuideProgressStore("fictional-a", FIRST_CALL_GUIDE).isUntouched(),
  ).toBe(false);
  // Closed in any version counts as remembered; another person's is not.
  menu.update({ stepId: "welcome", status: "skipped" });
  expect(
    new GuideProgressStore("fictional-a", {
      ...FIRST_CALL_GUIDE,
      version: "2",
    }).isUntouched(),
  ).toBe(false);
  expect(
    new GuideProgressStore("fictional-b", FIRST_CALL_GUIDE).isUntouched(),
  ).toBe(true);
});

it("works without localStorage and publishes changes to subscribers", () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("disabled");
  });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("disabled");
  });
  const store = new GuideProgressStore("fictional-a", FIRST_CALL_GUIDE);
  const listener = vi.fn();
  const unsubscribe = store.subscribe(listener);
  store.update({ stepId: "listen", status: "active" });
  expect(store.getSnapshot().stepId).toBe("listen");
  expect(listener).toHaveBeenCalledOnce();
  unsubscribe();
});

it("synchronises a same-user dismissal from another tab and ignores other users", () => {
  const store = new GuideProgressStore("fictional-a", FIRST_CALL_GUIDE);
  const listener = vi.fn();
  const unsubscribe = store.subscribe(listener);
  const key = store.key;
  localStorage.setItem(
    key,
    JSON.stringify({ stepId: "report", status: "completed" }),
  );
  window.dispatchEvent(new StorageEvent("storage", { key: "another-user" }));
  expect(listener).not.toHaveBeenCalled();
  window.dispatchEvent(new StorageEvent("storage", { key }));
  expect(store.getSnapshot()).toEqual({
    stepId: "report",
    status: "completed",
  });
  unsubscribe();
});

it("hides unavailable screens and only exposes owner steps to an organisation owner", () => {
  const first = FIRST_CALL_GUIDE.steps[0];
  const guide: GuideDefinition = {
    ...FIRST_CALL_GUIDE,
    steps: [
      first,
      { ...first, id: "invite", ownerOnly: true },
      { ...first, id: "policy", available: false, ownerOnly: true },
    ],
  };
  expect(eligibleGuideSteps(guide, false).map((step) => step.id)).toEqual([
    "welcome",
  ]);
  expect(eligibleGuideSteps(guide, true).map((step) => step.id)).toEqual([
    "welcome",
    "invite",
  ]);
  expect(
    FIRST_CALL_GUIDE.steps.some((step) =>
      step.href?.startsWith("/organisation"),
    ),
  ).toBe(false);
});
