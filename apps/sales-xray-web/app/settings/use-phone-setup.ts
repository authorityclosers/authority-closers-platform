"use client";

import { useEffect, useState } from "react";

import {
  onPhoneSignal,
  setupStatus,
  type SetupStatus,
} from "../leads/native-phone";

/**
 * This phone's own checklist (its Phone app, its recordings, what it allows),
 * read again when the app is back in front: undefined until it answers, null
 * where no phone app does.
 */
export function usePhoneSetup(): SetupStatus | null | undefined {
  const [setup, setSetup] = useState<SetupStatus | null | undefined>(undefined);
  useEffect(() => {
    let gone = false;
    const read = () =>
      void setupStatus().then((next) => {
        if (!gone) setSetup(next);
      });
    read();
    const stop = onPhoneSignal((signal) => {
      if (signal === "resume" || signal === "recordings") read();
    });
    return () => {
      gone = true;
      stop();
    };
  }, []);
  return setup;
}
