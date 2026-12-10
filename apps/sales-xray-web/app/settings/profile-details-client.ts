/**
 * The member's profile (migration 0135, 25 Oct 2026): user id, title, team, the photo
 * and how complete the profile is. The fields ride on the account profile read; this
 * parses them strictly and sends the three writes.
 */
import {
  ACCOUNT_PROFILE_PATH,
  type AccountProfileRecord,
} from "../account-profile-client";
import { downscaleSteps, squareCrop, type Crop } from "./photo-crop";

export type ProfileItem =
  | "photo"
  | "name"
  | "handle"
  | "title"
  | "team"
  | "phone";

export type ProfileCompletion = Readonly<{
  done: number;
  total: number;
  missing: readonly ProfileItem[];
}>;

export type ProfileDetails = Readonly<{
  handle: string | null;
  title: string | null;
  team: string | null;
  /** The details' own revision, sent back as expected_revision. */
  revision: number;
  avatarUrl: string | null;
  /** The person's own upload, which they can remove; a Google photo is not. */
  ownPhoto: boolean;
  /** The character the photo is, when it is one (owner #32, 26 Oct 2026). */
  character: string | null;
  /** The character shown without a photo, picked from the person id. */
  defaultCharacter: string | null;
  completion: ProfileCompletion | null;
}>;

const ITEMS: readonly ProfileItem[] = [
  "photo",
  "name",
  "handle",
  "title",
  "team",
  "phone",
];
const ITEM_WORDS: Record<ProfileItem, string> = {
  photo: "a photo",
  name: "your name",
  handle: "a user id",
  title: "your job title",
  team: "your team",
  phone: "your phone number",
};
const AVATAR =
  /^\/v1\/people\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/photo\?v=[0-9a-f]{8}$/;
const HANDLE = /^[a-z0-9][a-z0-9._-]{2,29}$/;
const CHARACTER = /^[a-z][a-z0-9-]{1,23}$/;
const characterKey = (value: unknown) =>
  typeof value === "string" && CHARACTER.test(value) ? value : null;
/** The stored photo is 256 px (person_photos.SIZE); the device sends 512 px. */
export const PHOTO_SIZE = 256;
export const PHOTO_UPLOAD_SIZE = 512;
export const DETAIL_MAX = 80;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const text = (value: unknown) =>
  typeof value === "string" && value.trim() ? value : null;

function completionOf(value: unknown): ProfileCompletion | null {
  if (
    !isRecord(value) ||
    !Number.isSafeInteger(value.done) ||
    !Number.isSafeInteger(value.total) ||
    !Array.isArray(value.missing)
  )
    return null;
  const done = Number(value.done);
  const total = Number(value.total);
  if (total < 1 || done < 0 || done > total) return null;
  const missing = value.missing.filter((item): item is ProfileItem =>
    ITEMS.includes(item as ProfileItem),
  );
  return { done, total, missing };
}

/** The new fields, read strictly from the account profile (older servers lack them). */
export function profileDetails(profile: AccountProfileRecord): ProfileDetails {
  const raw = profile as unknown as Record<string, unknown>;
  const avatar = raw.avatar_url;
  const revision = Number(raw.details_revision);
  return {
    handle: text(raw.handle),
    title: text(raw.title),
    team: text(raw.team),
    revision: Number.isSafeInteger(revision) && revision >= 0 ? revision : 0,
    avatarUrl:
      typeof avatar === "string" && AVATAR.test(avatar) ? avatar : null,
    ownPhoto: raw.own_photo === true,
    character: characterKey(raw.character),
    defaultCharacter: characterKey(raw.default_character),
    completion: completionOf(raw.completion),
  };
}

/** "a photo, a user id and your team" */
export function missingWords(items: readonly ProfileItem[]): string {
  const words = items.map((item) => ITEM_WORDS[item]);
  if (words.length < 2) return words[0] ?? "";
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

/** As the server keeps it: lower case, no leading @; null when it cannot be one. */
export function normalizeHandle(value: string): string | null {
  const handle = value.trim().replace(/^@+/, "").toLowerCase();
  return HANDLE.test(handle) ? handle : null;
}

export class ProfileDetailsError extends Error {
  constructor(
    readonly status: number,
    message = "",
  ) {
    super(message);
    this.name = "ProfileDetailsError";
  }
}

async function send(path: string, init: RequestInit): Promise<void> {
  const response = await fetch(path, {
    ...init,
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    headers: { accept: "application/json", ...init.headers },
  });
  if (response.ok) return;
  let detail = "";
  try {
    const body: unknown = await response.json();
    if (isRecord(body) && typeof body.detail === "string") detail = body.detail;
  } catch {
    // No readable reason; the status still says what happened.
  }
  throw new ProfileDetailsError(response.status, detail);
}

export function saveProfileDetails(
  input: Readonly<{
    handle: string | null;
    title: string;
    team: string;
    expected_revision: number;
  }>,
  signal?: AbortSignal,
): Promise<void> {
  return send(`${ACCOUNT_PROFILE_PATH}/details`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
    signal,
  });
}

export function uploadProfilePhoto(
  photo: Blob,
  signal?: AbortSignal,
): Promise<void> {
  return send(`${ACCOUNT_PROFILE_PATH}/photo`, {
    method: "PUT",
    headers: { "content-type": photo.type },
    body: photo,
    signal,
  });
}

/** One of the characters as your photo (owner #32, 26 Oct 2026). */
export function chooseCharacter(
  character: string,
  signal?: AbortSignal,
): Promise<void> {
  return send(`${ACCOUNT_PROFILE_PATH}/character`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ character }),
    signal,
  });
}

export function removeProfilePhoto(signal?: AbortSignal): Promise<void> {
  return send(`${ACCOUNT_PROFILE_PATH}/photo`, { method: "DELETE", signal });
}

/**
 * The photo cut square (a tall photo keeps more of its top, where faces are),
 * scaled down in halves with high-quality smoothing, as WebP where the browser
 * can (PNG otherwise). Decoding here also turns a phone's HEIC photo into
 * something we take. See photo-crop.ts (owner, 10 Dec 2026).
 */
export async function squarePhoto(
  file: Blob,
  size = PHOTO_UPLOAD_SIZE,
): Promise<Blob> {
  const image = await createImageBitmap(file);
  try {
    const crop = squareCrop(image.width, image.height);
    if (crop.side < 1) throw new Error("photo_unreadable");
    let source: CanvasImageSource = image;
    let from: Crop = crop;
    let canvas: HTMLCanvasElement | null = null;
    for (const step of downscaleSteps(crop.side, Math.min(size, crop.side))) {
      const next = document.createElement("canvas");
      next.width = step;
      next.height = step;
      const context = next.getContext("2d");
      if (!context) throw new Error("photo_unreadable");
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = "high";
      context.drawImage(
        source,
        from.x,
        from.y,
        from.side,
        from.side,
        0,
        0,
        step,
        step,
      );
      source = next;
      from = { x: 0, y: 0, side: step };
      canvas = next;
    }
    if (!canvas) throw new Error("photo_unreadable");
    const done = canvas;
    const photo = await new Promise<Blob | null>((resolve) =>
      done.toBlob(resolve, "image/webp", 0.9),
    );
    if (!photo) throw new Error("photo_unreadable");
    return photo;
  } finally {
    image.close();
  }
}
