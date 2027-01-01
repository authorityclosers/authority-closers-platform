"use client";

/** An existing Android installation gets this notice once, in Settings only. */
import { useEffect, useState } from "react";

import { isCompanyApp } from "../in-app";
import { inPhoneApp, phoneStatus } from "../leads/native-phone";
import { dismissNotice, notify } from "../notice-center";
import { replayWrites, useWrites } from "../sync/write-queue";
import { PLAY, unsentLine } from "./play";

export const PLAY_MOVE_SEEN = "sx.play.settings.seen";
let shownWithoutStorage = false;
function hidden(): boolean {
  try {
    return shownWithoutStorage || localStorage.getItem(PLAY_MOVE_SEEN) !== null;
  } catch {
    return shownWithoutStorage;
  }
}

function rememberSeen() {
  try {
    localStorage.setItem(PLAY_MOVE_SEEN, "1");
  } catch {
    shownWithoutStorage = true;
  }
}

export function PlayMoveCard() {
  const [shown, setShown] = useState(false);
  const { deviceTotal } = useWrites();
  useEffect(() => {
    if (isCompanyApp() || !inPhoneApp() || hidden()) return;
    let alive = true;
    void phoneStatus().then((status) => {
      // Builds that don't say their store are download-link builds too.
      if (
        alive &&
        status?.platform.toLowerCase() === "android" &&
        status.store !== "play" &&
        !hidden()
      )
        setShown(true);
    });
    return () => {
      alive = false;
    };
  }, []);
  useEffect(() => {
    if (shown)
      return () => {
        dismissNotice("play-move");
      };
  }, [shown]);
  useEffect(() => {
    if (!shown) return;
    rememberSeen();
    const later = async () => {
      setShown(false);
    };
    // An uninstall deletes changes not sent yet: no Switch until they're sent.
    if (deviceTotal > 0) {
      notify({
        id: "play-move",
        tone: "info",
        title: PLAY.cardTitle,
        message: `${unsentLine(deviceTotal)} Uninstalling this app now would delete ${
          deviceTotal === 1 ? "it" : "them"
        }. You can switch once ${deviceTotal === 1 ? "it's" : "they're"} sent.`,
        action: {
          label: "Send now",
          run: () => void replayWrites({ force: true }),
        },
        dismissLabel: "Got it",
        onDismiss: later,
      });
      return;
    }
    notify({
      id: "play-move",
      tone: "info",
      title: PLAY.cardTitle,
      message: PLAY.cardMessage,
      action: {
        label: "Switch to Play",
        icon: "open",
        run: () => {
          setShown(false);
          window.location.href = PLAY.url;
        },
      },
      dismissLabel: "Got it",
      // Stays until dismissed.
      onDismiss: later,
    });
  }, [shown, deviceTotal]);
  return null;
}
