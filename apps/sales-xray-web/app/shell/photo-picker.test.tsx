import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const client = vi.hoisted(() => ({
  squarePhoto: vi.fn(),
  uploadProfilePhoto: vi.fn(),
  removeProfilePhoto: vi.fn(),
}));
vi.mock("../settings/profile-details-client", async (original) => ({
  ...(await original<object>()),
  ...client,
}));
vi.mock("../people/characters", () => ({
  useCharacters: () => [{ key: "asha", label: "Asha", url: "/face" }],
}));

import type { AccountProfileRecord } from "../account-profile-client";
import { PhotoPicker } from "./photo-picker";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  client.squarePhoto.mockReset().mockResolvedValue(new Blob(["x"]));
  client.uploadProfilePhoto.mockReset().mockResolvedValue(undefined);
  client.removeProfilePhoto.mockReset().mockResolvedValue(undefined);
  URL.createObjectURL = vi.fn(() => "blob:new");
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function show(ownPhoto = false) {
  const onClose = vi.fn();
  const onPreview = vi.fn();
  const profile = { own_photo: ownPhoto } as unknown as AccountProfileRecord;
  await act(async () =>
    root.render(
      <PhotoPicker
        open
        onClose={onClose}
        onPreview={onPreview}
        profile={profile}
      />,
    ),
  );
  return { onClose, onPreview };
}
const names = () =>
  [...host.querySelectorAll("button")].map((item) => item.textContent);
const choose = (label: string) =>
  act(async () => {
    const input = host.querySelector<HTMLInputElement>(
      `[aria-label="${label}"]`,
    )!;
    Object.defineProperty(input, "files", {
      configurable: true,
      value: [new File(["x"], "me.jpg", { type: "image/jpeg" })],
    });
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });

it("offers Remove only when there is a photo, and the front camera", async () => {
  await show();
  expect(names()).toEqual(["Upload photo", "Take photo", "Choose a face"]);
  expect(
    host.querySelector('[aria-label="Take a photo"]')!.getAttribute("capture"),
  ).toBe("user");
  expect(
    host
      .querySelector('[aria-label="Choose a photo"]')!
      .hasAttribute("capture"),
  ).toBe(false);
  await show(true);
  expect(names()).toContain("Remove");
});

it("closes on a choice and shows the new photo while it is saved", async () => {
  client.uploadProfilePhoto.mockReturnValue(new Promise(() => {}));
  const { onClose, onPreview } = await show();
  await choose("Choose a photo");
  expect(onClose).toHaveBeenCalledOnce();
  expect(onPreview).toHaveBeenCalledExactlyOnceWith("blob:new");
});

it("goes back to the saved photo when the new one was not saved", async () => {
  client.uploadProfilePhoto.mockRejectedValue(new Error("offline"));
  const { onPreview } = await show();
  await choose("Take a photo");
  expect(onPreview).toHaveBeenLastCalledWith(null);
});

it("closes on Escape or a tap outside, which does nothing else", async () => {
  const { onClose } = await show();
  const under = vi.fn();
  const other = document.createElement("button");
  other.onclick = under;
  document.body.append(other);
  await act(async () => other.click());
  expect(onClose).toHaveBeenCalledOnce();
  expect(under).not.toHaveBeenCalled();
  const sheet = vi.fn();
  document.addEventListener("keydown", sheet);
  await act(async () => {
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
  });
  expect(onClose).toHaveBeenCalledTimes(2);
  expect(sheet).not.toHaveBeenCalled();
  document.removeEventListener("keydown", sheet);
  other.remove();
});
