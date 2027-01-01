import { renderToStaticMarkup } from "react-dom/server";
import { PLAY_OPT_IN_URL } from "../apps/play";
import { describe, expect, it } from "vitest";

import {
  ANDROID_APP,
  ANDROID_DOWNLOAD_READY,
  PhoneAppBanner,
  PhoneAppDialog,
} from "./phone-app";

describe("getting the phone app", () => {
  it("offers only the real app, never the Dev build", () => {
    const html = renderToStaticMarkup(
      <PhoneAppDialog open onClose={() => undefined} />,
    );
    expect(html).not.toContain("sales-xray-dev-android");
    expect(html).not.toContain("Sales XRay Dev");
    expect(ANDROID_APP).toBe(PLAY_OPT_IN_URL);
    expect(html).not.toMatch(/\.apk|github\.com|allow from this source/i);
    expect(html).toContain("Scan to open Google Play");
  });

  it("offers the Play app and keeps the other platforms", () => {
    const html = renderToStaticMarkup(
      <PhoneAppDialog open onClose={() => undefined} />,
    );
    expect(ANDROID_DOWNLOAD_READY).toBe(true);
    if (ANDROID_DOWNLOAD_READY) {
      expect(html).toContain(`href="${ANDROID_APP}"`);
      expect(html).toContain("<svg");
    } else {
      expect(html).not.toContain(".apk");
      expect(html).toContain("being tested");
    }
    expect(html).toContain("Coming");
  });

  it("keeps the banner out of the first paint", () => {
    expect(
      renderToStaticMarkup(<PhoneAppBanner onOpen={() => undefined} />),
    ).toBe("");
  });
});
