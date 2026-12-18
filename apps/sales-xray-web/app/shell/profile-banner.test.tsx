import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { AccountProfileRecord } from "../account-profile-client";
import {
  BannerPicker,
  BANNERS,
  ProfileBanner,
  shownBanner,
} from "./profile-banner";
import {
  bannerOf,
  moves,
  NO_CHOICE,
  type ProfileBannerChoice,
} from "./profile-banner-client";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const OWN = "/v1/me/sales-xray-profile/banner?v=0a1b2c3d";
const profile = (banner: unknown) =>
  ({ banner }) as unknown as AccountProfileRecord;
let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("reads the banner strictly, and none from an older server", () => {
  expect(bannerOf(null)).toEqual(NO_CHOICE);
  expect(bannerOf(profile(undefined))).toEqual(NO_CHOICE);
  expect(bannerOf(profile({ preset: null, url: OWN, animated: true }))).toEqual(
    { preset: null, url: OWN, animated: true },
  );
  expect(
    bannerOf(
      profile({ preset: "No Such", url: "https://elsewhere.example/x" }),
    ),
  ).toEqual(NO_CHOICE);
});

it("shows the first banner until one is picked, and none when asked", () => {
  expect(shownBanner(NO_CHOICE)).toBe("silk");
  expect(shownBanner({ ...NO_CHOICE, preset: "none" })).toBeNull();
  expect(shownBanner({ ...NO_CHOICE, preset: "voice" })).toBe("voice");
  // One a newer app saved.
  expect(shownBanner({ ...NO_CHOICE, preset: "later" })).toBe("silk");
  expect(BANNERS).toHaveLength(8);
});

it("knows a moving file from a still one", () => {
  const bytes = (text: string) => new TextEncoder().encode(text);
  expect(moves("image/gif", bytes("GIF89a"))).toBe(true);
  expect(moves("image/webp", bytes("RIFF....WEBPVP8X....ANIM"))).toBe(true);
  expect(moves("image/webp", bytes("RIFF....WEBPVP8 "))).toBe(false);
  expect(moves("image/jpeg", bytes("ANIM"))).toBe(false);
});

it("gives an animated banner a still for less motion", async () => {
  await act(async () =>
    root.render(
      <ProfileBanner choice={{ preset: null, url: OWN, animated: true }} />,
    ),
  );
  const still = host.querySelector("source")!;
  expect(still.media).toBe("(prefers-reduced-motion: reduce)");
  expect(still.getAttribute("srcset")).toBe(`${OWN}&still=1`);
});

async function picker(choice: ProfileBannerChoice = NO_CHOICE) {
  const calls: string[] = [];
  const onChoose = vi.fn(() => void calls.push("show"));
  const onBack = vi.fn(() => void calls.push("back"));
  const onSaved = vi.fn(() => void calls.push("saved"));
  await act(async () =>
    root.render(
      <BannerPicker
        choice={choice}
        onChoose={onChoose}
        onBack={onBack}
        onSaved={onSaved}
      />,
    ),
  );
  const tap = (name: string) =>
    act(async () =>
      host.querySelector<HTMLElement>(`[aria-label="${name}"]`)!.click(),
    );
  return { calls, onChoose, onBack, tap };
}

it("goes straight back to your card, with the save behind it", async () => {
  let answer: (response: Response) => void = () => {};
  const send = vi.fn(
    () => new Promise<Response>((resolve) => (answer = resolve)),
  );
  vi.stubGlobal("fetch", send);
  const { calls, onChoose, tap } = await picker();
  await tap("Voice");
  expect(onChoose).toHaveBeenCalledWith({
    preset: "voice",
    url: null,
    animated: false,
  });
  expect(calls).toEqual(["show", "back"]);
  expect(send).toHaveBeenCalledWith(
    "/v1/me/sales-xray-profile/banner/preset",
    expect.objectContaining({ method: "PUT", body: '{"preset":"voice"}' }),
  );
  await act(async () => answer(new Response("{}")));
  expect(calls).toEqual(["show", "back", "saved"]);
});

it("only goes back when the banner is already on", async () => {
  const send = vi.fn();
  vi.stubGlobal("fetch", send);
  const { calls, tap } = await picker({ ...NO_CHOICE, preset: "orbit" });
  await tap("Orbit");
  expect(calls).toEqual(["back"]);
  expect(send).not.toHaveBeenCalled();
});

it("puts the old banner back when it was not saved", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status: 503 })),
  );
  const { onChoose, tap } = await picker();
  await tap("Ember");
  expect(onChoose).toHaveBeenLastCalledWith(null);
});
