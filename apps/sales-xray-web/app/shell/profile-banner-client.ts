/**
 * The banner behind your card on the You sheet (owner, 18 Dec 2026: "an option
 * to upload their own banner ... many custom banners they can pick from ...
 * animated and GIF too"). The choice rides on the account profile read. Only
 * you see it. A still picture is cut to the banner's shape on the device; an
 * animated one goes as it is and the server makes it small.
 */
import {
  ACCOUNT_PROFILE_PATH,
  type AccountProfileRecord,
} from "../account-profile-client";

export type ProfileBannerChoice = Readonly<{
  /** A ready-made banner's key, "none", or null when nothing was chosen. */
  preset: string | null;
  /** Your own picture, which wins over the preset. */
  url: string | null;
  animated: boolean;
}>;

export const NO_CHOICE: ProfileBannerChoice = {
  preset: null,
  url: null,
  animated: false,
};

export const BANNER_PATH = `${ACCOUNT_PROFILE_PATH}/banner`;
export const BANNER_TYPES = "image/jpeg,image/png,image/webp,image/gif";
export const BANNER_MAX_BYTES = 5 * 1024 * 1024;
const WIDTH = 960;
const HEIGHT = 320;
const OWN = /^\/v1\/me\/sales-xray-profile\/banner\?v=[0-9a-f]{8}$/;
const PRESET = /^[a-z]{3,16}$/;

/** The banner on the profile, read strictly; older servers have none. */
export function bannerOf(
  profile: AccountProfileRecord | null,
): ProfileBannerChoice {
  const raw = (profile as unknown as { banner?: unknown } | null)?.banner;
  if (!raw || typeof raw !== "object") return NO_CHOICE;
  const value = raw as Record<string, unknown>;
  return {
    preset:
      typeof value.preset === "string" && PRESET.test(value.preset)
        ? value.preset
        : null,
    url:
      typeof value.url === "string" && OWN.test(value.url) ? value.url : null,
    animated: value.animated === true,
  };
}

export class BannerError extends Error {
  constructor(
    readonly status: number,
    message = "",
  ) {
    super(message);
    this.name = "BannerError";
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
    const body = (await response.json()) as { detail?: unknown };
    if (typeof body.detail === "string") detail = body.detail;
  } catch {
    // No readable reason; the status still says what happened.
  }
  throw new BannerError(response.status, detail);
}

export const saveBannerPreset = (preset: string) =>
  send(`${BANNER_PATH}/preset`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ preset }),
  });

export const uploadBanner = (picture: Blob) =>
  send(BANNER_PATH, {
    method: "PUT",
    headers: { "content-type": picture.type },
    body: picture,
  });

/** Whether the file moves: a GIF, an animated WebP (ANIM) or PNG (acTL). */
export function moves(type: string, head: Uint8Array): boolean {
  if (type === "image/gif") return true;
  const mark =
    type === "image/webp" ? "ANIM" : type === "image/png" ? "acTL" : "";
  if (!mark) return false;
  const codes = [...mark].map((letter) => letter.charCodeAt(0));
  return head.some((_, at) =>
    codes.every((code, next) => head[at + next] === code),
  );
}

/** Ready to send: an animated file as it is, anything else cut to 3 to 1. */
export async function prepareBanner(
  file: File,
): Promise<{ picture: Blob; animated: boolean }> {
  const head = new Uint8Array(await file.slice(0, 4096).arrayBuffer());
  if (moves(file.type, head)) {
    if (file.size > BANNER_MAX_BYTES) throw new BannerError(413);
    return { picture: file, animated: true };
  }
  const image = await createImageBitmap(file).catch(() => {
    throw new BannerError(0, "unreadable");
  });
  try {
    const scale = Math.max(WIDTH / image.width, HEIGHT / image.height);
    const canvas = document.createElement("canvas");
    canvas.width = WIDTH;
    canvas.height = HEIGHT;
    const context = canvas.getContext("2d");
    if (!context) throw new BannerError(0, "unreadable");
    context.imageSmoothingQuality = "high";
    const wide = image.width * scale;
    const tall = image.height * scale;
    context.drawImage(
      image,
      (WIDTH - wide) / 2,
      (HEIGHT - tall) / 2,
      wide,
      tall,
    );
    const picture = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/webp", 0.88),
    );
    if (!picture) throw new BannerError(0, "unreadable");
    return { picture, animated: false };
  } finally {
    image.close();
  }
}
