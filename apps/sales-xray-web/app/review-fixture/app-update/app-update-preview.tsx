"use client";

import { useSearchParams } from "next/navigation";
import { Suspense } from "react";

import { UpdateCard } from "../../app-compatibility-provider";
import { AppUpdatesView, newsRows } from "../../updates/app-updates-page";
import { NEWS } from "../../updates/news";
import { UpdateSheet, type Popup } from "../../updates/update-sheet";
import { say, type Facts } from "../../updates/update-state";

type Shown = Facts & {
  app: { version: string; store: "play" | "direct" | null } | null;
};

const PHONE: Shown = {
  place: "android",
  own: "aaaaaaaaaaaa",
  served: "aaaaaaaaaaaa",
  shell: {
    on: true,
    sha: "aaaaaaaaaaaa",
    builtAt: 900_000,
    live: {
      enabled: true,
      serving: "1.70.0",
      pending: null,
      checkedAt: null,
      lastResult: "current",
    },
    can: { check: false, restart: false, store: false },
  },
  closes: true,
  from: "play",
  storeVersion: null,
  checking: false,
  failed: false,
  checkedAt: 1_000_000,
  app: { version: "1.2.0", store: "play" },
};
const live = (patch: object, can = {}) => ({
  ...PHONE,
  shell: {
    ...PHONE.shell!,
    live: { ...PHONE.shell!.live!, ...patch },
    can: { ...PHONE.shell!.can, ...can },
  },
});
const pending = { version: "1.71.0", sha: "bbbbbbbbbbbb" };
const FACTS: Record<string, Shown> = {
  newest: PHONE,
  waiting: live({ pending }),
  swap: live({ pending }, { restart: true }),
  hand: { ...live({ pending }), closes: false },
  downloading: { ...PHONE, served: "bbbbbbbbbbbb" },
  store: { ...PHONE, storeVersion: "1.3.0" },
  iphone: {
    ...PHONE,
    place: "iphone",
    shell: null,
    storeVersion: "1.3.0",
    app: null,
  },
  old: { ...live({ lastResult: "needs_native" }), served: "bbbbbbbbbbbb" },
  direct: {
    ...live({ enabled: false }),
    served: "bbbbbbbbbbbb",
    from: "direct",
    app: { version: "0.3.1", store: "direct" },
  },
  held: { ...live({ lastResult: "rolled_back" }), served: "bbbbbbbbbbbb" },
  failed: { ...PHONE, failed: true, offline: true },
  broken: {
    ...live({ lastResult: "refused_signature" }),
    served: "bbbbbbbbbbbb",
  },
  checking: { ...PHONE, checking: true, served: null, checkedAt: null },
};
const POPUPS: Record<string, Popup> = {
  arrived: {
    kind: "arrived",
    lines: NEWS.slice(0, 3).map((entry) => entry.title),
  },
  ready: {
    kind: "ready",
    line: say("waiting", FACTS.waiting).line,
    takes: true,
  },
  "store-popup": {
    kind: "store",
    title: say("store", FACTS.store).title,
    line: say("store", FACTS.store).line,
  },
};
const nothing = () => undefined;

/**
 * Every state of App updates and its pop-ups (?state=newest, waiting, …,
 * arrived, ready, store-popup), and the card of an app too old to work (the
 * default), without changing any server's settings.
 */
function Preview() {
  const state = useSearchParams().get("state") ?? "";
  const facts = FACTS[state] ?? (POPUPS[state] ? FACTS.newest : null);
  if (!facts) return <UpdateCard />;
  return (
    <main style={{ padding: 14 }}>
      <AppUpdatesView
        facts={facts}
        now={1_000_000 + 12 * 60_000}
        news={newsRows(NEWS, [], facts.place === "iphone")}
        onTake={nothing}
        onStore={nothing}
        onCheck={nothing}
      />
      {POPUPS[state] ? (
        <UpdateSheet
          popup={POPUPS[state]}
          open
          onClose={nothing}
          onGo={nothing}
        />
      ) : null}
    </main>
  );
}

export function AppUpdatePreview() {
  return (
    <Suspense fallback={null}>
      <Preview />
    </Suspense>
  );
}
