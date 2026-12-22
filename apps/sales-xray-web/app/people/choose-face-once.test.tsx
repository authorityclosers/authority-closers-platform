import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  profile: null as Record<string, unknown> | null,
  notify: vi.fn(),
}));

vi.mock("../notice-center", () => ({ notify: state.notify }));
vi.mock("../ui/haptics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../ui/haptics")>()),
  haptic: () => undefined,
}));
vi.mock("../workspace-access", () => ({
  useWorkspaceAccess: () => ({
    authenticated: true,
    context: { personId: PERSON, sessionId: "s", tenantId: "t" },
  }),
}));
vi.mock("../shell/profile-store", () => ({
  PROFILE_UPDATED_EVENT: "sales-xray:profile-updated",
  invalidateShellProfile: () => undefined,
  useShellProfile: () => state.profile,
}));

import { CHARACTERS_PATH, resetCharactersForTests } from "./characters";
import { ChooseFaceLine } from "./choose-face-once";
import { FACE_LATER_KEY } from "./choose-face";

const PERSON = "0000000a-0000-4000-8000-000000000000";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// Choose your face, once (owner, 11 Dec 2026), on Home.
const LIST = [
  { key: "face-crew", label: "Short hair", kind: "person" },
  { key: "face-hijab", label: "Hijab", kind: "person" },
  // An older server's animal: never offered.
  { key: "fox", label: "Fox", kind: "animal" },
].map((item) => ({
  ...item,
  url: `${CHARACTERS_PATH}/${item.key}?v=0123abcd`,
}));

const bare = {
  name: "Anjali",
  avatar_url: null,
  own_photo: false,
  character: null,
  default_character: "fox",
};

let root: Root;
let host: HTMLDivElement;
const sent: { url: string; method?: string; body?: unknown }[] = [];
const updated = vi.fn();

beforeEach(() => {
  resetCharactersForTests();
  window.localStorage.clear();
  state.notify.mockReset();
  updated.mockReset();
  sent.length = 0;
  state.profile = { ...bare };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  window.addEventListener("sales-xray:profile-updated", updated);
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url === CHARACTERS_PATH) return Response.json({ characters: LIST });
    sent.push({ url, method: init?.method, body: init?.body });
    return Response.json({});
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  window.removeEventListener("sales-xray:profile-updated", updated);
  vi.unstubAllGlobals();
});

async function show() {
  await act(async () => root.render(<ChooseFaceLine />));
  await act(async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
  });
}

// The sheet slides away before its dialog closes.
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 400));
  });
const asked = () =>
  [...document.querySelectorAll("dialog[open]")].some((item) =>
    item.textContent?.includes("Choose your face"),
  );
const faces = () =>
  [
    ...document.querySelectorAll<HTMLButtonElement>(
      '[aria-label="Faces"] button',
    ),
  ].map((item) => item.textContent);
const button = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => item.textContent === label,
  )!;

const line = () => host.querySelector('section[aria-label="Choose your face"]');
const openIt = () => act(async () => button("Choose your face").click());

/** Home opened here on another day already. */
const cameBefore = () =>
  window.localStorage.setItem(
    `${FACE_LATER_KEY}:${PERSON}`,
    String(Date.now() - 1),
  );

it("lets a new person see Home first and asks from the next day", async () => {
  await show();
  expect(line()).toBeNull();
  // Home opened again the same day: still not asked.
  await act(async () => root.unmount());
  root = createRoot(host);
  await show();
  expect(line()).toBeNull();
  // The next day it asks.
  await act(async () => root.unmount());
  root = createRoot(host);
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 24 * 3600 * 1000);
  try {
    await show();
    expect(line()).not.toBeNull();
    // One line, never a sheet over the page.
    expect(asked()).toBe(false);
  } finally {
    vi.restoreAllMocks();
  }
});

it("asks someone with no photo in one line, and opens people's faces from it", async () => {
  cameBefore();
  await show();
  expect(line()).not.toBeNull();
  expect(asked()).toBe(false);
  await openIt();
  expect(asked()).toBe(true);
  expect(faces()).toEqual(["Short hair", "Hijab"]);

  await act(async () => button("Hijab").click());
  await settle();
  expect(sent).toEqual([
    {
      url: "/v1/me/sales-xray-profile/character",
      method: "PUT",
      body: JSON.stringify({ character: "face-hijab" }),
    },
  ]);
  expect(updated).toHaveBeenCalledTimes(1);
  expect(state.notify).toHaveBeenCalledWith(
    expect.objectContaining({ title: "Face saved" }),
  );
  expect(asked()).toBe(false);
  expect(line()).toBeNull();
});

it("Later puts it off on this device for 7 days", async () => {
  const before = Date.now();
  cameBefore();
  await show();
  await openIt();
  await act(async () => button("Later").click());
  await settle();
  expect(asked()).toBe(false);
  expect(line()).toBeNull();
  expect(sent).toEqual([]);
  const until = Number(
    window.localStorage.getItem(`${FACE_LATER_KEY}:${PERSON}`),
  );
  expect(until).toBeGreaterThanOrEqual(before + 7 * 24 * 3600 * 1000);

  // Back on Home the next day: not asked.
  await act(async () => root.unmount());
  root = createRoot(host);
  await show();
  expect(line()).toBeNull();
});

it("puts it off from the line's own cross too", async () => {
  cameBefore();
  await show();
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="Later"]')!.click(),
  );
  expect(line()).toBeNull();
  expect(
    Number(window.localStorage.getItem(`${FACE_LATER_KEY}:${PERSON}`)),
  ).toBeGreaterThan(Date.now());
});

it("never asks anyone with a photo or a chosen character", async () => {
  for (const over of [
    { avatar_url: `/v1/people/${PERSON}/photo?v=0123abcd` },
    {
      avatar_url: `/v1/people/${PERSON}/photo?v=0123abcd`,
      own_photo: true,
      character: "fox",
    },
  ]) {
    cameBefore();
    state.profile = { ...bare, ...over };
    await show();
    expect(line()).toBeNull();
  }
});

it("asks nothing when the server doesn't report photos and characters", async () => {
  cameBefore();
  state.profile = { name: "Anjali" };
  await show();
  expect(line()).toBeNull();
});
