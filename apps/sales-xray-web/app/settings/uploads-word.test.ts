import { describe, expect, it } from "vitest";

import type { AutoCaptureStatus } from "../leads/native-phone";
import { uploadsWord } from "./uploads-word";

// The word on the Call uploads row, in Settings and in Privacy: the same facts as the Call uploads screen it opens.
const status = (extra: Partial<AutoCaptureStatus> = {}): AutoCaptureStatus => ({
  supported: true,
  on: true,
  wifiOnly: false,
  health: "ok",
  ...extra,
});
const LOOK = { text: "Look", wants: true };

describe("uploadsWord", () => {
  it("says On only while nothing this phone needs is missing", () => {
    expect(uploadsWord(status())).toEqual({ text: "On" });
    expect(
      uploadsWord(
        status({
          callLogMatch: true,
          callLogSupported: true,
          notices: true,
          recordings: true,
        }),
      ),
    ).toEqual({ text: "On" });
  });

  it("asks to look while call history, notices or the recordings are not allowed", () => {
    // An app that calls itself fine and says only whether call history is allowed.
    expect(uploadsWord(status({ callLogMatch: false }))).toEqual(LOOK);
    // A newer one names each thing, and leads with it.
    for (const missing of [
      { callLogMatch: false, callLogSupported: true, health: "calls" },
      { notices: false, health: "notices" },
      { recordings: false, health: "folder" },
    ])
      expect(uploadsWord(status(missing)), missing.health).toEqual(LOOK);
  });

  it("asks to look while calls are held for a reason", () => {
    for (const health of [
      "profile",
      "allowance",
      "signed_out",
      "consent",
      "terms",
      "workspace",
      "network",
      "access",
      "review",
    ])
      expect(uploadsWord(status({ health })), health).toEqual(LOOK);
  });

  it("follows the seller's answer in Privacy", () => {
    expect(uploadsWord(status(), "on")).toEqual({ text: "On" });
    expect(uploadsWord(status(), "ask")).toEqual(LOOK);
    expect(uploadsWord(status({ callLogMatch: false }), "off")).toEqual({
      text: "Off",
    });
  });

  it("is Off while the switch is off, whatever else is missing", () => {
    expect(uploadsWord(status({ on: false, health: "off" }))).toEqual({
      text: "Off",
    });
    expect(
      uploadsWord(status({ on: false, health: "off", callLogMatch: false })),
    ).toEqual({ text: "Off" });
    // Stopped for a reason, not by the seller.
    expect(uploadsWord(status({ on: false, health: "notices" }))).toEqual(LOOK);
  });

  it("says nothing where no app sends calls by itself", () => {
    expect(uploadsWord(null)).toBeNull();
    expect(uploadsWord(status({ supported: false }))).toBeNull();
    // A build without call history: Call uploads says how to upload instead.
    expect(
      uploadsWord(status({ callLogSupported: false, callLogMatch: false })),
    ).toBeNull();
  });
});
