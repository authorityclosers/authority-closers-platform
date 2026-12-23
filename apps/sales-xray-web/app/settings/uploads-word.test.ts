import { describe, expect, it } from "vitest";

import type { AutoCaptureStatus, SetupStatus } from "../leads/native-phone";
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
const BY_HAND = { text: "By hand" };
/** The phone's own checklist: what it allows, and the Phone app that records. */
const checklist = (
  kind: "folder" | "private",
  recording: string,
  checks: Record<string, boolean> = {},
) =>
  ({
    checks,
    recorder: {
      kind,
      maker: "other",
      dialerLabel: "Phone",
      recording,
      folders: [],
      switchTo: null,
    },
  }) as Partial<SetupStatus> as SetupStatus;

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

  it("reads the phone's own checklist where the screen has it", () => {
    const ready = { notifications: true, recordings: true };
    expect(
      uploadsWord(status(), "on", checklist("folder", "on", ready)),
    ).toEqual({ text: "On" });
    for (const missing of [
      checklist("folder", "off", ready),
      checklist("folder", "on", { ...ready, notifications: false }),
      checklist("folder", "on", { ...ready, recordings: false }),
    ]) {
      expect(uploadsWord(status(), "on", missing)).toEqual(LOOK);
      expect(
        uploadsWord(status({ on: false, health: "off" }), "on", missing),
      ).toEqual({ text: "Off" });
    }
  });

  it("says By hand where the phone can't send calls by itself", () => {
    for (const on of [true, false])
      expect(
        uploadsWord(status({ on }), "on", checklist("private", "private")),
      ).toEqual(BY_HAND);
    // A build without call history: Call uploads says how to upload instead.
    expect(
      uploadsWord(status({ callLogSupported: false, callLogMatch: false })),
    ).toEqual(BY_HAND);
    expect(uploadsWord(status({ supported: false, on: false }))).toEqual(
      BY_HAND,
    );
  });

  it("says nothing where no phone app answers", () => {
    expect(uploadsWord(null)).toBeNull();
  });
});
