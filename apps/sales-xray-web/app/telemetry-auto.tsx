"use client";

/**
 * Automatic performance and usage telemetry (owner, 24 Oct 2026: "Build full
 * performance and usage telemetry"). Mounted once in the root layout; every
 * event goes through telemetry.ts, so nothing leaves the page unless the
 * server lists it for this person (on unless they or their workspace turned it
 * off in Settings, Privacy). What it measures:
 *
 * - Screens and the flow between them (sx.screen_viewed, with time on the last,
 *   and since 25 Oct how long it was on view), the app going to the background
 *   and the page closing on a screen (sx.screen_hidden).
 * - Tap to response for key actions (sx.action_timing): from the tap to the
 *   screen settling (no change for 150 ms, at most 10 s), and the browser's own
 *   input-to-paint time for that tap. The action is the element's
 *   `data-sx-action`, or what it plainly is: a lead or call row, a Call link,
 *   a tab, a navigation link, a button that opens a sheet.
 * - Web Vitals (LCP, INP, CLS, FCP, TTFB) and the app's start, with a short
 *   CPU test and, on Android, the phone's model (27 Oct 2026).
 * - Script errors: their class and a fingerprint of where they were thrown,
 *   never the message.
 * - Every API fetch/XHR timing (including failure and background), in bands;
 *   legacy slow-call metrics also remain. Ordinary clicks carry only role/grid,
 *   scroll reports depth quarters, and routes report time through paint frames.
 * - Rage taps (three in a second on one spot) and dead taps (a tap on
 *   something that looks tappable and changes nothing), with the screen zone
 *   and the element as the code names it (its data-sx-action or
 *   data-sx-feature, or its style's name), never its words.
 * - Features named with `data-sx-feature`.
 *
 * Never text, names, numbers or ids from the page.
 */
import { usePathname } from "next/navigation";
import { useReportWebVitals } from "next/web-vitals";
import { useEffect, useRef } from "react";

import { isCompanyApp } from "./in-app";
import { drainPhoneTelemetry, tellPhoneTelemetry } from "./leads/native-phone";
import { trackControlClick, watchNamedControls } from "./telemetry-controls";
import { afterFirstPaint } from "./shell/after-first-paint";
import { isResizeNote } from "./ui/on-resize";
import { requestBegan } from "./working-button";
import { isPassedCardClick } from "./ui/whole-card";
import {
  deviceModel,
  measureCpu,
  SCREEN_CHANGED_EVENT,
  screenOf,
  setActionTimer,
  telemetry,
  track,
  timingBand,
  type ErrorClass,
  type Screen,
  type TapTarget,
  type TapZone,
  type TelemetryEventName,
  type TelemetryEvents,
  type TimedAction,
} from "./telemetry";

const QUIET_MS = 150;
const MAX_ACTION_MS = 10_000;
const NO_CHANGE_MS = 1_000;
const SLOW_API_MS = 1_500;
const MAX_SLOW_APIS = 30;

const here = (): Screen =>
  typeof window === "undefined"
    ? "other"
    : screenOf(window.location.pathname, window.location.search);

const ms = (value: number) => Math.max(0, Math.round(value));

/** This page load's navigation timing, where the browser has one. */
function navigationEntry(): PerformanceNavigationTiming | undefined {
  try {
    return performance.getEntriesByType?.("navigation")[0] as
      | PerformanceNavigationTiming
      | undefined;
  } catch {
    return undefined;
  }
}

/** The key action a tap starts, or null for a tap that isn't one. */
export function actionOf(target: Element | null): TimedAction | null {
  if (!target) return null;
  // Call buttons time themselves from the call's real start: a touch on Call
  // isn't a call (leads/phone-call-steps.ts, 27 Oct 2026).
  if (target.closest("[data-sx-call]")) return null;
  const explicit = target
    .closest("[data-sx-action]")
    ?.getAttribute("data-sx-action");
  if (explicit)
    return ACTIONS.has(explicit) ? (explicit as TimedAction) : "other";
  if (target.closest('a[href^="tel:"]')) return "call_start";
  if (target.closest('[role="tab"]')) return "tab_switch";
  if (target.closest('[aria-haspopup="dialog"]')) return "sheet_open";
  if (target.closest("[data-call-row], a[href^='/analysis/calls/']"))
    return "report_open";
  if (target.closest("[data-lead-row]")) {
    // A button inside a lead row (call, message) is its own action.
    const button = target.closest("button, a");
    const label = button?.getAttribute("aria-label")?.toLowerCase() ?? "";
    if (button && /^call\b/.test(label)) return "call_start";
    if (button && button.closest("[data-lead-row]") !== button) return null;
    return "lead_open";
  }
  if (target.closest("nav a[href]")) return "nav_switch";
  return null;
}

const ACTIONS = new Set<string>([
  "lead_open",
  "call_start",
  "tab_switch",
  "outcome_save",
  "report_open",
  "nav_switch",
  "sheet_open",
  "search",
  "save",
  "send",
  "filter",
  "back",
  "other",
]);

const INTERACTIVE =
  'a[href], button, input, select, textarea, label, summary, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="option"], [role="switch"], [role="checkbox"], [tabindex], [data-sx-action]';

/** What kind of thing was tapped, never what it said. */
export function targetOf(target: Element): TapTarget {
  if (target.closest('[role="tab"]')) return "tab";
  if (target.closest("button, [role='button']")) return "button";
  if (target.closest("a[href], [role='link']")) return "link";
  if (target.closest("input, select, textarea")) return "input";
  if (
    target.closest(
      'summary, [role="switch"], [role="checkbox"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="radio"], [role="option"]',
    )
  )
    return "button";
  if (target.closest("[data-lead-row], [data-call-row], li, tr")) return "row";
  if (target.closest("svg")) return "icon";
  if (target.closest("img, picture")) return "image";
  if (target.closest("article, [data-card]")) return "card";
  return /^(P|SPAN|LABEL|H[1-6]|STRONG|EM)$/.test(target.tagName)
    ? "text"
    : "other";
}

/**
 * An API path with every id taken out ("/v1/leads/<uuid>/calls" becomes
 * "v1_leads_id_calls"): only plain lower-case words and the API version stay;
 * anything else (ids, numbers, emails, capitals) becomes "id".
 */
// Fixed route vocabulary only: even a lowercase personal slug must become id.
const ENDPOINT_WORDS = new Set(
  `v1 leads calls people settings lead-rules analysis
  organisations organisation prospects reports transcript coaching uploads upload
  account auth sessions me memberships tenants invites notifications integrations
  connectors status result stage stages board views preferences permissions profile
  search events tasks meetings suggestions messages chats billing plans credits
  provider phone recordings media sync home dashboard health capabilities devices
  tokens config exports imports batches capture outcomes templates contact contacts
  timeline note notes schedule assignment bulk handover customers service webhooks
  google meta facebook whatsapp email api keys analytics product-analytics privacy
  conversation-acquisition conversation acquisition submissions source library consent recording AI ai`
    .toLowerCase()
    .split(/\s+/),
);
export function endpointOf(path: string): string {
  const parts = path
    .split(/[?#]/)[0]
    .split("/")
    .filter(Boolean)
    .slice(0, 6)
    .map((part) =>
      /^v\d+$/.test(part)
        ? part
        : ENDPOINT_WORDS.has(part) && /^[a-z][a-z_-]{0,23}$/.test(part)
          ? part.replace(/-/g, "_")
          : "id",
    );
  return (parts.join("_").replace(/_+/g, "_") || "root").slice(0, 48);
}

/** When the page was out of view, in performance.now() time; the last ends null while it still is. */
export type HiddenSpans = Array<[number, number | null]>;

/** True when [start, end] touches a time out of view: the browser slows hidden pages, so their timings say nothing. */
export function overlapsHidden(
  spans: HiddenSpans,
  start: number,
  end: number,
): boolean {
  return spans.some(
    ([from, to]) => from <= end && (to === null || to >= start),
  );
}

type ResourceTiming = Pick<
  PerformanceResourceTiming,
  | "name"
  | "initiatorType"
  | "startTime"
  | "duration"
  | "responseStart"
  | "responseEnd"
> & { responseStatus?: number };

/**
 * An API call worth reporting: one whose answer took over 1.5 s to start or
 * that failed on the server. Slow is time to the first byte, so a recording or
 * a long transcript downloading is not a slow server (27 Oct 2026); null for
 * the rest, other origins and the telemetry itself, and calls the page spent
 * out of view.
 */
export function slowCall(
  entry: ResourceTiming,
  origin: string,
  hidden: HiddenSpans,
): TelemetryEvents["sx.api_slow"] | null {
  if (
    entry.initiatorType !== "fetch" &&
    entry.initiatorType !== "xmlhttprequest"
  )
    return null;
  let url: URL;
  try {
    url = new URL(entry.name);
  } catch {
    return null;
  }
  if (
    url.origin !== origin ||
    !url.pathname.startsWith("/v1/") ||
    url.pathname.startsWith("/v1/telemetry/")
  )
    return null;
  const end = entry.responseEnd || entry.startTime + entry.duration;
  if (overlapsHidden(hidden, entry.startTime, end)) return null;
  const wait =
    entry.responseStart > 0
      ? entry.responseStart - entry.startTime
      : entry.duration;
  const code = entry.responseStatus ?? 0;
  if (wait < SLOW_API_MS && code < 500) return null;
  return {
    endpoint: endpointOf(url.pathname),
    status:
      code >= 500
        ? "5xx"
        : code >= 400
          ? "4xx"
          : code >= 300
            ? "3xx"
            : code >= 200
              ? "2xx"
              : "unknown",
    ms: ms(entry.duration),
    wait_ms: ms(wait),
  };
}

/** Every API resource, including fast and background requests. Telemetry itself
 * is excluded to prevent a feedback loop. Resource Timing also covers XHR. */
export function apiTiming(
  entry: ResourceTiming,
  origin: string,
  hidden: HiddenSpans,
): TelemetryEvents["sx.api_timing"] | null {
  if (!["fetch", "xmlhttprequest"].includes(entry.initiatorType)) return null;
  let url: URL;
  try {
    url = new URL(entry.name);
  } catch {
    return null;
  }
  if (
    url.origin !== origin ||
    !url.pathname.startsWith("/v1/") ||
    url.pathname.startsWith("/v1/telemetry/")
  )
    return null;
  const code = entry.responseStatus ?? 0;
  return {
    endpoint: endpointOf(url.pathname),
    status:
      code >= 500
        ? "5xx"
        : code >= 400
          ? "4xx"
          : code >= 300
            ? "3xx"
            : code >= 200
              ? "2xx"
              : entry.responseEnd === 0
                ? "network"
                : "unknown",
    band: timingBand(Math.max(0, entry.duration)),
    background: overlapsHidden(
      hidden,
      entry.startTime,
      entry.responseEnd || entry.startTime + entry.duration,
    )
      ? "yes"
      : "no",
  };
}

/** Observe completion and rejection of every fetch. Resource Timing supplies
 * earlier buffered requests and XHR; fetch failures may have no resource entry. */
function watchFetch(
  hidden: HiddenSpans,
  cleanups: Array<() => void>,
): number | null {
  if (typeof window.fetch !== "function") return null;
  const original = window.fetch;
  const installed = performance.now();
  const wrapped: typeof fetch = (input, init) => {
    const start = performance.now();
    const screen = here();
    // The tapped button shows it is working until then (working-button.ts).
    const answered = requestBegan();
    const report = (code: number) => {
      answered();
      try {
        if (!telemetry.active()) return;
        const raw =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.href
              : input.url;
        const end = performance.now();
        const call = apiTiming(
          {
            name: new URL(raw, window.location.origin).href,
            initiatorType: "fetch",
            startTime: start,
            duration: end - start,
            responseStart: code ? end : 0,
            responseEnd: code ? end : 0,
            responseStatus: code,
          },
          window.location.origin,
          hidden,
        );
        if (call) track("sx.api_timing", { ...call, screen });
      } catch {
        /* Measurement never changes a fetch outcome. */
      }
    };
    try {
      return original.call(window, input, init).then(
        (response) => {
          report(response.status);
          return response;
        },
        (error: unknown) => {
          report(0);
          throw error;
        },
      );
    } catch (error) {
      report(0);
      throw error;
    }
  };
  window.fetch = wrapped;
  cleanups.push(() => {
    if (window.fetch === wrapped) window.fetch = original;
  });
  return installed;
}

/** XHR completion/error/abort, including browsers that omit failed resource entries. */
function watchXhr(
  hidden: HiddenSpans,
  cleanups: Array<() => void>,
): number | null {
  if (typeof XMLHttpRequest === "undefined") return null;
  const proto = XMLHttpRequest.prototype;
  const open = proto.open;
  const send = proto.send;
  const urls = new WeakMap<XMLHttpRequest, string>();
  const pending = new Set<() => void>();
  const installed = performance.now();
  const opened: typeof proto.open = function (
    this: XMLHttpRequest,
    method: string,
    url: string | URL,
    async: boolean = true,
    user?: string | null,
    password?: string | null,
  ) {
    urls.set(this, String(url));
    return open.call(this, method, url, async, user, password);
  };
  const sent: typeof proto.send = function (this: XMLHttpRequest, body) {
    const start = performance.now();
    const screen = here();
    const raw = urls.get(this);
    const cleanup = () => {
      this.removeEventListener("loadend", finished);
      pending.delete(cleanup);
    };
    const finished = () => {
      cleanup();
      try {
        if (!raw || !telemetry.active()) return;
        const end = performance.now();
        const call = apiTiming(
          {
            name: new URL(raw, window.location.origin).href,
            initiatorType: "xmlhttprequest",
            startTime: start,
            duration: end - start,
            responseStart: this.status ? end : 0,
            responseEnd: this.status ? end : 0,
            responseStatus: this.status,
          },
          window.location.origin,
          hidden,
        );
        if (call) track("sx.api_timing", { ...call, screen });
      } catch {
        /* Never expose a body, status exception or request URL. */
      }
    };
    pending.add(cleanup);
    this.addEventListener("loadend", finished, { once: true });
    try {
      return send.call(this, body);
    } catch (error) {
      finished();
      throw error;
    }
  };
  proto.open = opened;
  proto.send = sent;
  cleanups.push(() => {
    for (const cleanup of pending) cleanup();
    if (proto.open === opened) proto.open = open;
    if (proto.send === sent) proto.send = send;
  });
  return installed;
}

export function scrollDepth(
  top: number,
  height: number,
  viewport: number,
): 0 | 25 | 50 | 75 | 100 {
  const range = height - viewport;
  if (range <= 0) return 100;
  return (Math.floor(Math.max(0, Math.min(1, top / range)) * 4) * 25) as
    | 0
    | 25
    | 50
    | 75
    | 100;
}

/** Run `work` once the page is idle (at most 5 s on), or a second on where the browser can't say; the cancel. */
export function whenIdle(work: () => void): () => void {
  if (typeof window.requestIdleCallback === "function") {
    const handle = window.requestIdleCallback(work, { timeout: 5_000 });
    return () => window.cancelIdleCallback(handle);
  }
  const timer = setTimeout(work, 1_000);
  return () => clearTimeout(timer);
}

const ERROR_CLASSES = new Set<string>([
  "typeerror",
  "referenceerror",
  "rangeerror",
  "syntaxerror",
  "chunkloaderror",
  "aborterror",
  "networkerror",
  "securityerror",
  "notallowederror",
  "quotaexceedederror",
  "error",
]);

/** FNV-1a, 32 bits, as 8 hex characters. */
export function fingerprint(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/** Where a tap landed: the viewport in 4 rows of 3 ("r1c1" top left). */
export function zoneOf(
  x: number,
  y: number,
  width: number,
  height: number,
): TapZone | null {
  if (!(width > 0 && height > 0) || !Number.isFinite(x + y)) return null;
  const row = Math.min(4, Math.max(1, Math.floor((y / height) * 4) + 1));
  const column = Math.min(3, Math.max(1, Math.floor((x / width) * 3) + 1));
  return `r${row}c${column}` as TapZone;
}

const LABEL = /^[a-z0-9][a-z0-9._-]{0,31}$/;
// A CSS module's class as the build names it: "leads-table-module__x1Y2z__row"
// (Turbopack) or "leads-table_row__x1Y2z" (webpack); the file and the style.
const MODULE_CLASS = [
  /^([A-Za-z0-9-]+?)(?:-module)?__[A-Za-z0-9_-]+?__([A-Za-z][A-Za-z0-9-]*)$/,
  /^([A-Za-z0-9-]+?)(?:-module)?_([A-Za-z][A-Za-z0-9-]*)__[A-Za-z0-9_-]{5}$/,
];

/** An element's style as code names it ("leads-table.stagechip"), or null. */
export function styleOf(element: Element): string | null {
  for (const name of Array.from(element.classList ?? [])) {
    for (const pattern of MODULE_CLASS) {
      const found = pattern.exec(name);
      if (!found) continue;
      const label = `${found[1]}.${found[2]}`.toLowerCase().slice(0, 32);
      if (LABEL.test(label)) return label;
    }
  }
  return null;
}

/**
 * The element a tap landed on as the code names it: its data-sx-feature or
 * data-sx-action, else the nearest style's name within four levels. Never its
 * text, label or link.
 */
export function elementOf(target: Element): string | null {
  const named = target.closest("[data-sx-feature], [data-sx-action]");
  const code =
    named?.getAttribute("data-sx-feature") ??
    named?.getAttribute("data-sx-action");
  if (code && LABEL.test(code)) return code;
  let node: Element | null = target;
  for (let depth = 0; node && depth < 4; depth += 1) {
    const style = styleOf(node);
    if (style) return style;
    node = node.parentElement;
  }
  return null;
}

/** A fingerprint of an element's place: the tags and styles above it. */
export function placeOf(target: Element): string {
  const parts: string[] = [];
  let node: Element | null = target;
  for (let depth = 0; node && depth < 6; depth += 1) {
    parts.push(`${node.tagName.toLowerCase()}:${styleOf(node) ?? ""}`);
    node = node.parentElement;
  }
  return fingerprint(parts.join(">"));
}

/** A rage or dead tap's place: zone, element and fingerprint. */
function tapPlace(event: MouseEvent, target: Element) {
  const zone = zoneOf(
    event.clientX,
    event.clientY,
    window.innerWidth,
    window.innerHeight,
  );
  const element = elementOf(target);
  return {
    ...(zone ? { zone } : {}),
    ...(element ? { element } : {}),
    where: placeOf(target),
  };
}

/** An error's class, where it was thrown (a fingerprint) and whose code threw it. */
export function errorFacts(
  error: unknown,
  origin: string,
): {
  error: ErrorClass;
  where: string;
  source: "app" | "vendor" | "extension" | "unknown";
} {
  const name = error instanceof Error ? error.name.toLowerCase() : "error";
  const errorClass = (ERROR_CLASSES.has(name) ? name : "other") as ErrorClass;
  const stack = error instanceof Error ? (error.stack ?? "") : "";
  // The first frame with a file: its file name and line, no query or host.
  const frame =
    /((?:https?|chrome-extension|moz-extension):\/\/[^\s)]+?):(\d+):(\d+)/.exec(
      stack,
    );
  const file = frame?.[1] ?? "";
  const source = !file
    ? "unknown"
    : /^(chrome|moz)-extension:/.test(file)
      ? "extension"
      : file.startsWith(origin)
        ? "app"
        : "vendor";
  const base = file.split("?")[0].split("/").pop() ?? "";
  return {
    error: errorClass,
    where: fingerprint(`${errorClass}|${base}:${frame?.[2] ?? ""}`),
    source,
  };
}

/** The Android app's own events the page sends for it (app 1.0.26+). */
const PHONE_EVENTS = new Set<string>([
  "sx.app_launch",
  "sx.app_frames",
  "sx.app_exit",
  "sx.device_profile",
  "sx.device_state",
  "sx.network_state",
  "sx.permission_snapshot",
  // After each capture scan (apps PR #27).
  "sx.capture_scan",
]);

/**
 * The phone app's side of the switch: tell it whether this person is recorded,
 * then send what it collected. Null (nothing told, nothing sent) until the
 * server has answered for someone signed in.
 */
export async function syncPhone(): Promise<boolean | null> {
  const on = await telemetry.collecting();
  if (on === null) return null;
  await tellPhoneTelemetry(on);
  if (!on) return false;
  for (const event of await drainPhoneTelemetry())
    if (PHONE_EVENTS.has(event.name)) {
      const name = event.name as TelemetryEventName;
      // The server checks every value against the event's definition.
      track(name, event.fields as unknown as TelemetryEvents[typeof name]);
    }
  return true;
}

type Timing = {
  action: TimedAction;
  start: number;
  last: number | null;
  screen: Screen;
  quiet: ReturnType<typeof setTimeout> | null;
  cap: ReturnType<typeof setTimeout>;
  observer: MutationObserver;
  /** The finger or pointer that pressed: if it turns into a scroll, no tap. */
  pointer: number | null;
};

/**
 * A press on the tab or place already shown: nothing is meant to change, so
 * it is not timed (a re-tap of the chosen stage tab read as "no change").
 */
export function alreadyShown(target: Element): boolean {
  return !!target.closest(
    '[role="tab"][aria-selected="true"], [aria-current="page"]',
  );
}

/**
 * The last screen shown, how long it has been on view (seen, plus the time
 * since it last came into view), and whether the last navigation was Back.
 */
type PageState = {
  screen: {
    name: Screen;
    since: number;
    seen: number;
    visibleSince: number | null;
  } | null;
  backed: boolean;
};
type Page = { current: PageState };

/** How long the screen has been on view so far, at `now`. */
export function seenSoFar(
  screen: { seen: number; visibleSince: number | null },
  now: number,
): number {
  return ms(
    screen.seen +
      (screen.visibleSince === null ? 0 : now - screen.visibleSince),
  );
}

const visible = () =>
  typeof document === "undefined" || document.visibilityState !== "hidden";

function showScreen(page: Page, pathname: string | null) {
  if (!pathname || !telemetry.active()) return;
  const now = performance.now();
  const name = screenOf(pathname, window.location.search);
  const previous = page.current.screen;
  if (previous?.name === name) return;
  const navigation = navigationEntry();
  track("sx.screen_viewed", {
    screen: name,
    from: previous?.name ?? "none",
    nav: !previous
      ? navigation?.type === "reload"
        ? "reload"
        : "first"
      : page.current.backed
        ? "back"
        : "push",
    ...(previous
      ? {
          stay_ms: ms(now - previous.since),
          seen_ms: seenSoFar(previous, now),
        }
      : {}),
  });
  page.current.backed = false;
  page.current.screen = {
    name,
    since: now,
    seen: 0,
    visibleSince: visible() ? now : null,
  };
}

// At most one "went to the background" a half minute: a seller calling from
// the app leaves for the dialler on every call.
const BACKGROUND_EVERY_MS = 30_000;

/** The page going out of view, coming back, and closing, on the current screen. */
function watchVisibility(page: Page, cleanups: Array<() => void>) {
  let lastBackground = -Infinity;
  const onVisibility = () => {
    const screen = page.current.screen;
    if (!screen) return;
    const now = performance.now();
    if (visible()) {
      screen.visibleSince ??= now;
      return;
    }
    screen.seen = seenSoFar(screen, now);
    screen.visibleSince = null;
    if (!telemetry.active() || now - lastBackground < BACKGROUND_EVERY_MS)
      return;
    lastBackground = now;
    track("sx.screen_hidden", {
      screen: screen.name,
      kind: "background",
      seen_ms: screen.seen,
    });
    void telemetry.flush(true);
  };
  // The page closing: the screen it ended on and how long that was seen.
  const onLeave = () => {
    const screen = page.current.screen;
    if (!screen || !telemetry.active()) return;
    track("sx.screen_hidden", {
      screen: screen.name,
      kind: "exit",
      seen_ms: seenSoFar(screen, performance.now()),
    });
    // telemetry.ts flushed on this pagehide already, before this was queued.
    void telemetry.flush(true);
  };
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("pagehide", onLeave);
  cleanups.push(() => {
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("pagehide", onLeave);
  });
}

function listenAll(page: Page, cleanups: Array<() => void>) {
  const listen = <K extends keyof WindowEventMap>(
    kind: K,
    handler: (event: WindowEventMap[K]) => void,
    options?: AddEventListenerOptions,
  ) => {
    window.addEventListener(kind, handler, options);
    cleanups.push(() => window.removeEventListener(kind, handler, options));
  };

  listen("popstate", () => {
    page.current.backed = true;
  });

  // A lead opened or closed on Leads changes only the address's ?lead=.
  const changed = () => {
    try {
      showScreen(page, window.location.pathname);
    } catch {
      // Nothing to record.
    }
  };
  window.addEventListener(SCREEN_CHANGED_EVENT, changed);
  cleanups.push(() =>
    window.removeEventListener(SCREEN_CHANGED_EVENT, changed),
  );

  watchVisibility(page, cleanups);
  cleanups.push(watchNamedControls(here));

  // The phone app: once the server has answered for someone signed in (the
  // session arrives a moment after the first paint), and on every return.
  let phoneTimer: ReturnType<typeof setTimeout> | null = null;
  const phone = (attempt = 0) => {
    if (phoneTimer) clearTimeout(phoneTimer);
    phoneTimer = null;
    void syncPhone()
      .then((result) => {
        if (result === null && attempt < 4)
          phoneTimer = setTimeout(() => phone(attempt + 1), 3_000);
      })
      .catch(() => {
        // The phone app or the server didn't answer: next return.
      });
  };
  // The first sync after the page's first paint (it reads the taxonomy).
  const firstSync = afterFirstPaint(() => phone());
  const onVisible = () => {
    if (document.visibilityState === "visible") phone();
  };
  document.addEventListener("visibilitychange", onVisible);
  cleanups.push(() => {
    firstSync();
    document.removeEventListener("visibilitychange", onVisible);
    if (phoneTimer) clearTimeout(phoneTimer);
  });

  // The app's start: page open to the first screen working (this effect). It
  // goes out once the app is idle, with the CPU test run then and, on Android,
  // the phone's model (owner, 27 Oct 2026: the app on the slowest phones).
  try {
    const navigation = navigationEntry();
    const started = ms(performance.now());
    let warm = false;
    try {
      warm = sessionStorage.getItem("sx-started") === "1";
      sessionStorage.setItem("sx-started", "1");
    } catch {
      // Private windows can refuse storage: count it as a cold start.
    }
    const type = navigation?.type;
    const screen = here();
    cleanups.push(
      whenIdle(() => {
        let cpu: number | null = null;
        try {
          cpu = measureCpu();
        } catch {
          // No JSON or no clock: the start goes out without the test.
        }
        void deviceModel(navigator)
          .catch(() => null)
          .then((model) =>
            track("sx.app_start", {
              start: warm ? "warm" : "cold",
              ms: started,
              ...(type === "navigate" ||
              type === "reload" ||
              type === "back_forward" ||
              type === "prerender"
                ? { nav_type: type }
                : {}),
              screen,
              ...(cpu === null ? {} : { cpu_ms: cpu }),
              ...(model ? { model_label: model } : {}),
            }),
          );
      }),
    );
  } catch {
    // No performance timeline: nothing to say about the start.
  }

  // Every script error; class and fingerprint only, never the message.
  const reportError = (kind: "error" | "rejection", error: unknown) => {
    if (!telemetry.active()) return;
    const facts = errorFacts(error, window.location.origin);
    const chunk =
      facts.error === "chunkloaderror" ||
      (error instanceof Error && /loading chunk/i.test(error.message));
    track("sx.js_error", {
      kind: chunk ? "chunk" : kind,
      ...facts,
      screen: here(),
    });
  };
  listen("error", (event) => {
    // The browser's note about sizes is not a fault of the page.
    if (!event.error && isResizeNote(event.message)) return;
    reportError("error", event.error);
  });
  listen("unhandledrejection", (event) =>
    reportError("rejection", event.reason),
  );

  // Slow or failed API calls, from the browser's own timings, leaving out any
  // the page spent out of view.
  const hidden: HiddenSpans = visible() ? [] : [[0, null]];
  const onHidden = () => {
    const now = performance.now();
    const last = hidden[hidden.length - 1];
    if (!visible()) {
      if (!last || last[1] !== null) hidden.push([now, null]);
    } else if (last && last[1] === null) last[1] = now;
    if (hidden.length > 50) hidden.splice(0, hidden.length - 50);
  };
  document.addEventListener("visibilitychange", onHidden);
  cleanups.push(() =>
    document.removeEventListener("visibilitychange", onHidden),
  );
  const fetchSince = watchFetch(hidden, cleanups);
  const xhrSince = watchXhr(hidden, cleanups);
  let slowApis = 0;
  const lastSlow = new Map<string, number>();
  if (typeof PerformanceObserver !== "undefined") {
    try {
      const resources = new PerformanceObserver((list) => {
        if (!telemetry.active()) return;
        for (const entry of list.getEntries() as PerformanceResourceTiming[]) {
          const since = entry.initiatorType === "fetch" ? fetchSince : xhrSince;
          const all =
            since !== null && entry.startTime >= since
              ? null
              : apiTiming(entry, window.location.origin, hidden);
          if (all) track("sx.api_timing", { ...all, screen: here() });
          const call = slowCall(entry, window.location.origin, hidden);
          if (!call) continue;
          const at = performance.now();
          if (
            slowApis >= MAX_SLOW_APIS ||
            at - (lastSlow.get(call.endpoint) ?? -Infinity) < 30_000
          )
            continue;
          slowApis += 1;
          lastSlow.set(call.endpoint, at);
          track("sx.api_slow", { ...call, screen: here() });
        }
      });
      resources.observe({ type: "resource", buffered: true });
      cleanups.push(() => resources.disconnect());
    } catch {
      // An old browser without resource timing.
    }
  }

  // The browser's input-to-paint time for recent taps (Event Timing).
  const paints: Array<{ start: number; duration: number }> = [];
  if (typeof PerformanceObserver !== "undefined") {
    try {
      const events = new PerformanceObserver((list) => {
        for (const entry of list.getEntries())
          paints.push({ start: entry.startTime, duration: entry.duration });
        if (paints.length > 40) paints.splice(0, paints.length - 40);
      });
      events.observe({
        type: "event",
        buffered: true,
        durationThreshold: 16,
      } as PerformanceObserverInit);
      cleanups.push(() => events.disconnect());
    } catch {
      // Event Timing is Chrome and Android WebView only.
    }
  }
  const paintFor = (start: number) => {
    const near = paints.filter((item) => Math.abs(item.start - start) < 100);
    return near.length
      ? ms(Math.max(...near.map((item) => item.duration)))
      : null;
  };

  // Tap to response for key actions.
  let timing: Timing | null = null;
  const finish = (result: "settled" | "timeout" | "no_change") => {
    const current = timing;
    if (!current) return;
    timing = null;
    current.observer.disconnect();
    if (current.quiet) clearTimeout(current.quiet);
    clearTimeout(current.cap);
    const end =
      result === "settled" && current.last !== null
        ? current.last
        : performance.now();
    const paint = paintFor(current.start);
    track("sx.action_timing", {
      action: current.action,
      ms: ms(Math.min(end - current.start, MAX_ACTION_MS)),
      result,
      ...(paint !== null ? { paint_ms: paint } : {}),
      screen: current.screen,
    });
  };
  // A press that became a scroll or a swipe (the stage tabs' strip, a list):
  // it was never a tap, so nothing is recorded (27 Oct 2026: swipes across
  // the stage tabs read as taps that changed nothing).
  const drop = () => {
    const current = timing;
    if (!current) return;
    timing = null;
    current.observer.disconnect();
    if (current.quiet) clearTimeout(current.quiet);
    clearTimeout(current.cap);
  };
  const begin = (
    action: TimedAction,
    start: number,
    pointer: number | null = null,
  ) => {
    if (timing) finish(timing.last !== null ? "settled" : "no_change");
    const observer = new MutationObserver(() => {
      const current = timing;
      if (!current) return;
      current.last = performance.now();
      if (current.quiet) clearTimeout(current.quiet);
      current.quiet = setTimeout(() => finish("settled"), QUIET_MS);
    });
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
    timing = {
      action,
      start,
      last: null,
      screen: here(),
      quiet: setTimeout(() => {
        if (timing && timing.last === null) finish("no_change");
      }, NO_CHANGE_MS),
      cap: setTimeout(() => finish("timeout"), MAX_ACTION_MS),
      observer,
      pointer,
    };
  };
  const onPointer = (event: PointerEvent) => {
    if (!telemetry.active() || !(event.target instanceof Element)) return;
    const action = actionOf(event.target);
    if (!action) return;
    if (
      (action === "tab_switch" || action === "nav_switch") &&
      alreadyShown(event.target)
    )
      return;
    // The tap's own time (it counts the input delay slow phones add), unless
    // the browser gives one off the page's clock.
    const now = performance.now();
    const stamp = event.timeStamp;
    begin(
      action,
      stamp > 0 && stamp <= now && now - stamp < 5_000 ? stamp : now,
      typeof event.pointerId === "number" ? event.pointerId : null,
    );
  };
  setActionTimer((action) => {
    if (telemetry.active()) begin(action, performance.now());
  });
  cleanups.push(() => setActionTimer(null));
  const onCancel = (event: PointerEvent) => {
    if (timing && timing.pointer !== null && timing.pointer === event.pointerId)
      drop();
  };
  document.addEventListener("pointerdown", onPointer, {
    capture: true,
    passive: true,
  });
  document.addEventListener("pointercancel", onCancel, {
    capture: true,
    passive: true,
  });
  cleanups.push(() => {
    document.removeEventListener("pointerdown", onPointer, { capture: true });
    document.removeEventListener("pointercancel", onCancel, { capture: true });
  });

  // Rage taps, dead taps and named features.
  let taps: Array<{ at: number; x: number; y: number }> = [];
  const onClick = (event: MouseEvent) => {
    if (!telemetry.active() || !(event.target instanceof Element)) return;
    const target = event.target;
    // A card passing a click on to its main link or button (ui/whole-card.ts):
    // the person's own click on the card was the tap; this one only names
    // the feature it opens.
    const passed = isPassedCardClick(event);
    const zone = zoneOf(
      event.clientX,
      event.clientY,
      window.innerWidth,
      window.innerHeight,
    );
    if (zone && !passed)
      track("sx.tap", { target: targetOf(target), zone, screen: here() });
    trackControlClick(target, targetOf(target), zone, here());
    if (passed) return;
    const at = performance.now();
    taps = [
      ...taps.filter(
        (tap) =>
          at - tap.at < 1_000 &&
          Math.hypot(tap.x - event.clientX, tap.y - event.clientY) < 24,
      ),
      { at, x: event.clientX, y: event.clientY },
    ];
    if (taps.length >= 3) {
      taps = [];
      const action = actionOf(target);
      track("sx.tap_issue", {
        kind: "rage",
        target: targetOf(target),
        ...(action ? { action } : {}),
        screen: here(),
        ...tapPlace(event, target),
      });
      return;
    }
    // A dead tap: it looks tappable, isn't, and nothing changes.
    if (
      target.closest(INTERACTIVE) ||
      getComputedStyle(target).cursor !== "pointer"
    )
      return;
    const path = window.location.href;
    const place = tapPlace(event, target);
    let changed = false;
    const observer = new MutationObserver(() => {
      changed = true;
    });
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
    setTimeout(() => {
      observer.disconnect();
      if (!changed && window.location.href === path)
        track("sx.tap_issue", {
          kind: "dead",
          target: targetOf(target),
          screen: here(),
          ...place,
        });
    }, 700);
  };
  document.addEventListener("click", onClick, { capture: true, passive: true });
  cleanups.push(() =>
    document.removeEventListener("click", onClick, { capture: true }),
  );

  // Passive scroll listener also sees nested scroll panes. Coalesce browser events
  // and record each newly reached quarter once per pane and route.
  let depths = new WeakMap<Element, number>();
  let scrollPath = window.location.pathname + window.location.search;
  let scrollTimer: ReturnType<typeof setTimeout> | null = null;
  let scrolled: Element | null = null;
  const onScroll = (event: Event) => {
    if (!telemetry.active() || !visible()) return;
    scrolled =
      event.target instanceof Element
        ? event.target
        : (document.scrollingElement ?? document.documentElement);
    if (scrollTimer !== null) return;
    scrollTimer = setTimeout(() => {
      scrollTimer = null;
      const element = scrolled;
      if (!element || !telemetry.active() || !visible()) return;
      const path = window.location.pathname + window.location.search;
      if (path !== scrollPath) {
        depths = new WeakMap();
        scrollPath = path;
      }
      const depth = scrollDepth(
        element.scrollTop,
        element.scrollHeight,
        element.clientHeight,
      );
      if (depth <= (depths.get(element) ?? -1)) return;
      depths.set(element, depth);
      track("sx.scroll_depth", { depth, screen: here() });
    }, 250);
  };
  document.addEventListener("scroll", onScroll, {
    capture: true,
    passive: true,
  });
  cleanups.push(() => {
    document.removeEventListener("scroll", onScroll, { capture: true });
    if (scrollTimer !== null) clearTimeout(scrollTimer);
  });
  cleanups.unshift(() => finish("settled"));
}

export function TelemetryAuto() {
  return isCompanyApp() ? null : <BrowserTelemetry />;
}

function BrowserTelemetry() {
  const pathname = usePathname();
  const page = useRef<PageState>({ screen: null, backed: false });
  const routeStarted = useRef<number | null>(null);
  const firstRoute = useRef(true);

  // Start at the navigation input, finish after React commits and the browser
  // has two paint opportunities. Never retain or send a link's href.
  useEffect(() => {
    const start = (event: Event) => {
      if (
        event.type === "popstate" ||
        (event.target instanceof Element && event.target.closest("a[href]"))
      )
        routeStarted.current = performance.now();
    };
    document.addEventListener("click", start, { capture: true, passive: true });
    window.addEventListener("popstate", start);
    return () => {
      document.removeEventListener("click", start, { capture: true });
      window.removeEventListener("popstate", start);
    };
  }, []);

  useEffect(() => {
    if (!pathname) return;
    const first = firstRoute.current;
    firstRoute.current = false;
    const begin = first ? 0 : (routeStarted.current ?? performance.now());
    routeStarted.current = null;
    const screen = screenOf(pathname, window.location.search);
    const nav = first ? "first" : page.current.backed ? "back" : "push";
    let second = 0;
    const frame = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => {
        if (telemetry.active() && visible())
          track("sx.route_timing", {
            screen,
            nav,
            band: timingBand(performance.now() - begin),
          });
      });
    });
    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(second);
    };
  }, [pathname]);

  useReportWebVitals((metric) => {
    try {
      if (!telemetry.active()) return;
      const name = metric.name.toLowerCase();
      if (!["lcp", "inp", "cls", "fcp", "ttfb"].includes(name)) return;
      track("sx.web_vital", {
        metric: name as "lcp" | "inp" | "cls" | "fcp" | "ttfb",
        value: ms(name === "cls" ? metric.value * 1000 : metric.value),
        rating: metric.rating.replace("-", "_") as
          | "good"
          | "needs_improvement"
          | "poor",
        screen: here(),
      });
    } catch {
      // Nothing to record.
    }
  });

  // Screens and the flow between them. Telemetry never breaks a page: any
  // failure here is swallowed.
  useEffect(() => {
    try {
      showScreen(page, pathname);
    } catch {
      // Nothing to record.
    }
  }, [pathname]);

  // Everything that listens for the whole page's life.
  useEffect(() => {
    const cleanups: Array<() => void> = [];
    try {
      listenAll(page, cleanups);
    } catch {
      // A browser missing something: record less, never break the page.
    }
    return () => {
      for (const cleanup of cleanups) {
        try {
          cleanup();
        } catch {
          // Already gone.
        }
      }
    };
  }, []);

  return null;
}
