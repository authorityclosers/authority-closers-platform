// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const notices = vi.hoisted(() => ({ notify: vi.fn(), dismissNotice: vi.fn() }));
vi.mock("../notice-center", () => notices);
const opener = vi.hoisted(() => ({ openSettings: vi.fn() }));
vi.mock("../settings-open", async (original) => ({
  ...(await original<object>()),
  ...opener,
}));
vi.mock("./profile-details-client", async (original) => ({
  ...(await original<typeof import("./profile-details-client")>()),
  // happy-dom has no image decoder; the crop is the browser's job.
  squarePhoto: vi.fn(async () => new Blob(["webp"], { type: "image/webp" })),
}));

import { invalidateShellProfile } from "../shell/profile-store";
import { ProfileCompletionCard, ProfileDetailsPanel } from "./profile-details";
import {
  missingWords,
  normalizeHandle,
  profileDetails,
} from "./profile-details-client";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const PERSON = "5f0c2a1e-3b4d-4c5e-8f6a-7b8c9d0e1f2a";
const PHOTO = `/v1/people/${PERSON}/photo?v=0a1b2c3d`;
const PROFILE = {
  name: "Fictional Seller",
  email: "seller@example.test",
  photo_url: null,
  phone_number_e164: "+919800000000",
  phone_verified: true,
  profile_complete: true,
  revision: 3,
  handle: null,
  title: null,
  team: null,
  details_revision: 0,
  avatar_url: null,
  own_photo: false,
  completion: {
    done: 2,
    total: 6,
    missing: ["photo", "handle", "title", "team"],
  },
};

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  notices.notify.mockReset();
  opener.openSettings.mockReset();
  invalidateShellProfile();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const settle = () =>
  act(async () => new Promise((done) => setTimeout(done, 0)));
const input = (name: string) =>
  host.querySelector(`input[name="${name}"]`) as HTMLInputElement;
const button = (words: string) =>
  Array.from(host.querySelectorAll("button")).find((item) =>
    item.textContent?.includes(words),
  );
function type(field: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const submit = () =>
  act(async () => {
    host
      .querySelector("form")
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });

type Call = { url: string; method: string; type?: string; body?: unknown };
function serve(answer: (call: Call) => Response) {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const call: Call = {
        url,
        method: init?.method ?? "GET",
        type: headers["content-type"],
        body:
          typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      };
      calls.push(call);
      return answer(call);
    }),
  );
  return calls;
}

it("reads the profile fields strictly and words what is missing", () => {
  const record = {
    ...PROFILE,
    handle: "priya.s",
    avatar_url: PHOTO,
    own_photo: true,
    character: "owl",
    default_character: "Fox <b>",
    completion: { done: 3, total: 6, missing: ["photo", "admin", "team"] },
  };
  expect(profileDetails(record as never)).toEqual({
    handle: "priya.s",
    title: null,
    team: null,
    revision: 0,
    avatarUrl: PHOTO,
    ownPhoto: true,
    // The character the photo is; a key that isn't one is dropped (owner #32).
    character: "owl",
    defaultCharacter: null,
    completion: { done: 3, total: 6, missing: ["photo", "team"] },
  });
  const elsewhere = { ...PROFILE, avatar_url: "https://elsewhere.test/a.png" };
  expect(profileDetails(elsewhere as never).avatarUrl).toBeNull();
  const odd = { ...PROFILE, completion: { done: 7, total: 6, missing: [] } };
  expect(profileDetails(odd as never).completion).toBeNull();
  expect(missingWords(["photo", "handle", "team"])).toBe(
    "a photo, a user id and your team",
  );
  expect(missingWords(["phone"])).toBe("your phone number");
  expect(normalizeHandle(" @Priya.S ")).toBe("priya.s");
  expect(normalizeHandle("ab")).toBeNull();
  expect(normalizeHandle("-priya")).toBeNull();
});

/** Taps a row, types in its place and saves it there. */
const change = async (label: string, name: string, value: string) => {
  if (!input(name)) await act(async () => button(label)?.click());
  type(input(name), value);
  await submit();
  await settle();
};

it("saves one row in its place, sending the others back as they are", async () => {
  let current: object = PROFILE;
  const calls = serve(({ method }) => {
    if (method === "PUT")
      current = { ...PROFILE, details_revision: 1, handle: "priya.s" };
    return Response.json(current);
  });
  await act(async () => root.render(<ProfileDetailsPanel />));
  await settle();
  // Nothing to save until a row is opened.
  expect(host.querySelector("form")).toBeNull();
  await change("User id", "handle", "@Priya.S");
  expect(calls.filter((call) => call.method === "PUT")).toEqual([
    {
      url: "/v1/me/sales-xray-profile/details",
      method: "PUT",
      type: "application/json",
      body: { handle: "priya.s", title: "", team: "", expected_revision: 0 },
    },
  ]);
  expect(host.querySelector("form")).toBeNull();
  expect(button("User id")?.textContent).toContain("priya.s");
  // The same value again sends nothing.
  await change("User id", "handle", "priya.s");
  expect(calls.filter((call) => call.method === "PUT")).toHaveLength(1);
});

it("says why a user id cannot be saved, at its row, keeping the draft", async () => {
  const calls = serve(({ method }) =>
    method === "PUT"
      ? Response.json(
          { detail: "That user id is taken. Try another." },
          { status: 409 },
        )
      : Response.json(PROFILE),
  );
  await act(async () => root.render(<ProfileDetailsPanel />));
  await settle();
  await change("User id", "handle", "a");
  expect(host.querySelector("[role='alert']")?.textContent).toContain(
    "3 to 30 letters",
  );
  expect(calls.some((call) => call.method === "PUT")).toBe(false);
  type(input("handle"), "priya.s");
  expect(host.querySelector("[role='alert']")).toBeNull();
  await submit();
  await settle();
  expect(host.querySelector("[role='alert']")?.textContent).toBe(
    "That user id is taken. Try another.",
  );
  expect(input("handle").value).toBe("priya.s");
});

it("crops a chosen photo, uploads it, and offers Remove for the person's own", async () => {
  let current: object = PROFILE;
  const calls = serve(({ method, url }) => {
    if (method === "PUT" && url.endsWith("/photo"))
      current = { ...PROFILE, avatar_url: PHOTO, own_photo: true };
    return Response.json(current);
  });
  await act(async () => root.render(<ProfileDetailsPanel />));
  await settle();
  const avatar = () =>
    host.querySelector<HTMLButtonElement>("button[aria-label$=' photo']");
  await act(async () => avatar()?.click());
  expect(button("Upload photo")).toBeTruthy();
  expect(button("Remove")).toBeUndefined();
  // Upload opens the photo library, never the camera.
  const picker = host.querySelector<HTMLInputElement>(
    "input[aria-label='Choose a photo']",
  )!;
  expect(picker.hasAttribute("capture")).toBe(false);
  Object.defineProperty(picker, "files", {
    configurable: true,
    value: [new File(["jpeg"], "me.jpg", { type: "image/jpeg" })],
  });
  await act(async () => {
    picker.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await settle();
  await settle();
  expect(calls.find((call) => call.method === "PUT")).toMatchObject({
    url: "/v1/me/sales-xray-profile/photo",
    type: "image/webp",
  });
  expect(
    [...host.querySelectorAll("img")].map((image) => image.getAttribute("src")),
  ).toContain(PHOTO);
  await act(async () => avatar()?.click());
  expect(button("Remove")).toBeTruthy();
});

it("shows the Home card until the profile is complete", async () => {
  serve(() => Response.json(PROFILE));
  await act(async () => root.render(<ProfileCompletionCard />));
  await settle();
  expect(host.textContent).toContain("2 of 6");
  await act(async () => button("Finish profile")?.click());
  expect(opener.openSettings).toHaveBeenCalledWith("profile");
  await act(async () => root.unmount());
  invalidateShellProfile();
  root = createRoot(host);
  serve(() =>
    Response.json({
      ...PROFILE,
      completion: { done: 6, total: 6, missing: [] },
    }),
  );
  await act(async () => root.render(<ProfileCompletionCard />));
  await settle();
  expect(host.textContent).toBe("");
});

// Owner, 18 Dec 2026: one way back on the banner, the name once, no subtitles.
it("shows the person once, with one way back and the sign-in email locked", async () => {
  serve(() => Response.json(PROFILE));
  await act(async () => root.render(<ProfileDetailsPanel />));
  await settle();
  expect(host.textContent!.split("Fictional Seller")).toHaveLength(2);
  expect(host.querySelectorAll("[data-settings-back]")).toHaveLength(1);
  expect(host.textContent).toContain("seller@example.test");
  expect(host.querySelector('[aria-label="Can\'t be changed"]')).toBeTruthy();
  expect(button("Phone")?.textContent).toContain("+919800000000");
  expect(host.textContent).not.toContain("Not verified");
  expect(host.querySelector('[aria-label="Add a photo"]')).toBeTruthy();
  expect(host.querySelector('[aria-label="Change your banner"]')).toBeTruthy();
});

it("says when the phone number isn't verified yet", async () => {
  serve(() => Response.json({ ...PROFILE, phone_verified: false }));
  await act(async () => root.render(<ProfileDetailsPanel />));
  await settle();
  expect(button("Phone")?.textContent).toContain("Not verified yet");
});

// Opus UX pass, 29 Oct 2026: a name saved in one case shows with capitals.
it("shows a name saved in lower case with capitals", async () => {
  serve(() => Response.json({ ...PROFILE, name: "vikram example" }));
  await act(async () => root.render(<ProfileDetailsPanel />));
  await settle();
  expect(host.textContent).toContain("Vikram Example");
  expect(host.textContent).not.toContain("vikram example");
});

// Owner, 19 Nov 2026: work and personal Gmails; the profile leads to adding one.
it("opens Sign-in & security from the profile to add another Google account", async () => {
  serve(() => Response.json(PROFILE));
  await act(async () => root.render(<ProfileDetailsPanel />));
  await settle();
  await act(async () => button("Google")!.click());
  expect(opener.openSettings).toHaveBeenCalledWith("security");
});
