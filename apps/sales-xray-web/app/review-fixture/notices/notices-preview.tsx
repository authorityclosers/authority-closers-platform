"use client";

/**
 * The app's notices with made-up news, for the visual matrix: `?show=` one of
 * busy, offline, slow, gone, saved, undo, report, two.
 */

import { useSearchParams } from "next/navigation";
import { Suspense, useEffect } from "react";

import { notify, type Notice } from "../../notice-center";
import { movedNotice, movingNotice } from "../../select-workspace";

const again = () => {};
const NAME = "Fictional Traders";

const KINDS: Record<string, (Notice | null)[]> = {
  busy: [movedNotice("busy", NAME, again)],
  offline: [movedNotice("offline", NAME, again)],
  slow: [movingNotice(NAME)],
  gone: [movedNotice("gone", NAME, again)],
  saved: [{ id: "saved", tone: "success", title: "Target saved" }],
  undo: [
    {
      id: "undo",
      tone: "success",
      title: "Asha Example moved to Won",
      timeout: 60_000,
      action: { label: "Undo", run: again },
    },
  ],
  report: [
    {
      id: "report",
      tone: "error",
      title: "Your leads didn’t load",
      message: "They are safe. The list is from a moment ago.",
      reference: "3f0c1a2b-0000-4000-8000-000000000000",
      action: { label: "Try again", run: again },
    },
  ],
  two: [
    movedNotice("busy", NAME, again),
    {
      id: "due",
      tone: "due",
      title: "Call Ravi Example at 4:30 pm",
      message: "He asked for the final price.",
      action: { label: "Open", run: again, icon: "none" },
    },
  ],
};

function Raise() {
  const show = useSearchParams().get("show") ?? "busy";
  useEffect(() => {
    for (const notice of KINDS[show] ?? []) if (notice) notify(notice);
  }, [show]);
  return null;
}

export function NoticesPreview() {
  return (
    <main style={{ minHeight: "100dvh", padding: 24 }}>
      <Suspense>
        <Raise />
      </Suspense>
    </main>
  );
}
