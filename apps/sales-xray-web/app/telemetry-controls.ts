import {
  screenOf,
  telemetry,
  track,
  type FeatureSwipeAction,
  type Screen,
  type TapTarget,
  type TapZone,
  type TelemetryEvents,
} from "./telemetry";

const CODE = /^[a-z][a-z0-9_]{0,47}$/;
const VALUE_CODE = /^[a-z0-9_]{1,48}$/;
const NAMED = "[data-sx-feature]";
const NATIVE_CHANGE = 'select, input[type="checkbox"], input[type="radio"]';
const TOGGLE =
  '[role="switch"], [role="checkbox"], [role="menuitemcheckbox"], [aria-pressed]';
const CHOICE =
  '[role="tab"], [role="option"], [role="radio"], [role="menuitemradio"]';
const INTERACTIVE = `button, a[href], input, select, textarea, summary, [role="button"], [role="link"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], ${TOGGLE}, ${CHOICE}`;
const OVERLAY =
  'dialog, [role="dialog"], [role="alertdialog"], [role="menu"], [data-sx-overlay]';
const NAMED_OVERLAY = `${NAMED}:is(${OVERLAY})`;
const SEARCH = "input[data-sx-search][data-sx-feature]";
const SEARCH_IDLE_MS = 1_500;

type Feature = TelemetryEvents["sx.feature_used"];
type ScreenReader = () => Screen;

function code(node: Element | null, attribute: string) {
  const value = node?.getAttribute(attribute);
  const pattern = attribute === "data-sx-value" ? VALUE_CODE : CODE;
  return value && pattern.test(value) ? value : undefined;
}

function report(
  control: Element,
  screen: Screen,
  kind: NonNullable<Feature["kind"]>,
  choice?: Element,
) {
  const feature = code(control, "data-sx-feature");
  if (!feature) return;
  const value =
    code(choice ?? null, "data-sx-value") ?? code(control, "data-sx-value");
  track("sx.feature_used", { feature, screen, kind, ...(value && { value }) });
}

/** Name the click independently of the existing role/grid tap. */
export function trackControlClick(
  target: Element,
  tapTarget: TapTarget,
  zone: TapZone | null,
  screen: Screen,
) {
  // Labels can forward a second click to their input. The input owns the use.
  const interactive = target.closest(INTERACTIVE);
  if (
    !interactive &&
    (target.closest("label")?.control || target.closest("[data-whole-card]"))
  )
    return;

  const control = target.closest(NAMED);
  const mode = control?.getAttribute("data-sx-kind");
  const overlay = control?.matches(OVERLAY);
  if (
    control &&
    overlay &&
    interactive?.hasAttribute("data-sx-overlay-close")
  ) {
    report(control, screen, "tap", interactive);
    return;
  }
  if (control && !overlay && !control.matches("form")) {
    if (
      interactive?.matches(NATIVE_CHANGE) ||
      mode === "submit" ||
      mode === "managed"
    )
      return;
    const feature = code(control, "data-sx-feature");
    if (feature) {
      const kind =
        mode === "more" || mode === "toggle" || mode === "change"
          ? mode
          : interactive?.matches(TOGGLE)
            ? "toggle"
            : interactive?.matches(CHOICE)
              ? "change"
              : "tap";
      if (
        kind === "change" &&
        interactive?.matches(
          '[aria-selected="true"], [aria-checked="true"], [aria-pressed="true"]',
        )
      )
        return;
      const current =
        interactive?.getAttribute("aria-checked") ??
        interactive?.getAttribute("aria-pressed");
      if (
        kind === "toggle" &&
        current &&
        !code(interactive, "data-sx-value") &&
        !code(control, "data-sx-value")
      ) {
        track("sx.feature_used", {
          feature,
          screen,
          kind,
          value: current === "true" ? "off" : "on",
        });
      } else {
        report(control, screen, kind, interactive ?? undefined);
      }
      return;
    }
  }

  if (!interactive) return;
  track("sx.feature_used", {
    feature: "unnamed",
    screen,
    kind: "tap",
    target: tapTarget,
    ...(zone && { zone }),
  });
  if (process.env.NODE_ENV === "development") {
    // A DOM node, its labels and its selector can all contain private data.
    console.warn("Unnamed Sales Xray control", {
      element: interactive.localName,
      target: tapTarget,
      zone,
      screen,
    });
  }
}

/** Emit only when an existing gesture handler commits the action. */
export function trackControlGesture(
  feature: string,
  gesture:
    | { kind: "swipe"; value: "left" | "right"; action: FeatureSwipeAction }
    | { kind: "refresh" | "long_press" | "close" },
) {
  if (!CODE.test(feature) || !telemetry.active()) return;
  const screen = screenOf(window.location.pathname, window.location.search);
  track("sx.feature_used", { feature, screen, ...gesture });
}

export function trackControlChange(
  feature: string | undefined,
  kind: "change" | "toggle",
  value?: string,
) {
  if (!feature || !CODE.test(feature) || !telemetry.active()) return;
  const screen = screenOf(window.location.pathname, window.location.search);
  track("sx.feature_used", {
    feature,
    screen,
    kind,
    ...(value && VALUE_CODE.test(value) && { value }),
  });
}

const queryBucket = (length: number): Feature["query_len"] =>
  length <= 2 ? "1-2" : length <= 5 ? "3-5" : "6+";

function resultBucket(input: HTMLInputElement): Feature["results"] {
  const count = input.getAttribute("data-sx-results");
  if (!count || !/^\d+$/.test(count)) return undefined;
  const total = Number(count);
  return total === 0 ? "0" : total <= 5 ? "1-5" : total <= 20 ? "6-20" : "21+";
}

function watchSearches(here: ScreenReader) {
  const nonempty = new WeakSet<HTMLInputElement>();
  const timers = new Map<HTMLInputElement, ReturnType<typeof setTimeout>>();

  function markPrefilled(event: Event) {
    const input = event.target;
    if (
      input instanceof HTMLInputElement &&
      input.matches(SEARCH) &&
      input.value.trim()
    )
      nonempty.add(input);
  }

  function clear(input: HTMLInputElement, feature: string) {
    clearTimeout(timers.get(input));
    timers.delete(input);
    const hadQuery = nonempty.delete(input);
    if (hadQuery || input.value.trim())
      track("sx.feature_used", {
        feature,
        screen: here(),
        kind: "search_cleared",
      });
  }

  function onClearClick(event: MouseEvent) {
    if (!(event.target instanceof Element) || !telemetry.active()) return;
    const button = event.target.closest("[data-sx-clears]");
    if (button?.matches(":disabled, [aria-disabled=true]")) return;
    const feature = code(button, "data-sx-clears");
    if (!feature) return;
    const input = document.querySelector<HTMLInputElement>(
      `${SEARCH}[data-sx-feature="${feature}"]`,
    );
    if (input) clear(input, feature);
  }

  function onInput(event: Event) {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || !input.matches(SEARCH)) return;
    clearTimeout(timers.get(input));
    timers.delete(input);
    const feature = code(input, "data-sx-feature");
    if (!feature || !telemetry.active()) return;
    const length = input.value.trim().length;
    if (!length) {
      clear(input, feature);
      return;
    }
    nonempty.add(input);
    if ((event as InputEvent).isComposing) return;
    const screen = here();
    const query_len = queryBucket(length);
    timers.set(
      input,
      setTimeout(() => {
        timers.delete(input);
        if (
          !input.isConnected ||
          !telemetry.active() ||
          here() !== screen ||
          input.value.trim().length !== length
        )
          return;
        const results = resultBucket(input);
        track("sx.feature_used", {
          feature,
          screen,
          kind: "searched",
          query_len,
          ...(results && { results }),
        });
      }, SEARCH_IDLE_MS),
    );
  }

  document.addEventListener("focusin", markPrefilled);
  document.addEventListener("click", onClearClick, true);
  // Capture input before a framework handler updates or removes the element.
  document.addEventListener("input", onInput, true);
  document.addEventListener("compositionend", onInput, true);
  return () => {
    document.removeEventListener("focusin", markPrefilled);
    document.removeEventListener("click", onClearClick, true);
    document.removeEventListener("input", onInput, true);
    document.removeEventListener("compositionend", onInput, true);
    for (const timer of timers.values()) clearTimeout(timer);
  };
}

function overlayVisible(node: Element) {
  if (node.matches("dialog:not([open])")) return false;
  if (
    node.closest('[hidden], [aria-hidden="true"], [inert], details:not([open])')
  )
    return false;
  const style = getComputedStyle(node);
  return style.display !== "none" && style.visibility !== "hidden";
}

function watchOverlays(here: ScreenReader) {
  type OpenOverlay = Pick<Feature, "feature" | "screen" | "value">;
  let open = new Map<Element, OpenOverlay>();
  const update = () => {
    const next = new Map<Element, OpenOverlay>();
    if (telemetry.active()) {
      const screen = here();
      for (const node of document.querySelectorAll(NAMED_OVERLAY)) {
        const feature = code(node, "data-sx-feature");
        if (!feature || !overlayVisible(node)) continue;
        const previous = open.get(node);
        const value = code(node, "data-sx-value");
        next.set(
          node,
          previous?.feature === feature
            ? previous
            : { feature, screen, ...(value && { value }) },
        );
      }
      for (const [node, overlay] of open) {
        if (next.get(node) !== overlay)
          track("sx.feature_used", { ...overlay, kind: "close" });
      }
      for (const [node, overlay] of next) {
        if (open.get(node) !== overlay)
          track("sx.feature_used", { ...overlay, kind: "open" });
      }
    }
    open = next;
  };
  update();
  const observer = new MutationObserver(update);
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: [
      "open",
      "hidden",
      "aria-hidden",
      "inert",
      "role",
      "data-sx-feature",
      "data-sx-overlay",
    ],
  });
  return () => observer.disconnect();
}

export function watchNamedControls(here: ScreenReader) {
  function onChange(event: Event) {
    const input = event.target;
    if (
      !(input instanceof Element) ||
      !input.matches(NATIVE_CHANGE) ||
      !telemetry.active()
    )
      return;
    const control = input.closest(NAMED);
    if (!control || control.matches(OVERLAY) || control.matches("form")) return;
    if (input instanceof HTMLSelectElement) {
      report(control, here(), "change", input.options[input.selectedIndex]);
    } else if (input instanceof HTMLInputElement) {
      if (input.type === "radio" && !input.checked) return;
      const value = code(input, "data-sx-value");
      if (input.type === "radio" || value || code(control, "data-sx-value")) {
        report(
          control,
          here(),
          input.type === "radio" ? "change" : "toggle",
          input,
        );
      } else {
        const feature = code(control, "data-sx-feature");
        if (feature)
          track("sx.feature_used", {
            feature,
            screen: here(),
            kind: "toggle",
            value: input.checked ? "on" : "off",
          });
      }
    }
  }

  function onSubmit(event: SubmitEvent) {
    if (!telemetry.active() || !(event.target instanceof HTMLFormElement))
      return;
    const button = event.submitter;
    if (button?.matches('[data-sx-feature][data-sx-kind="submit"]')) {
      report(button, here(), "submit");
    } else if (event.target.matches(NAMED)) {
      report(event.target, here(), "submit");
    }
  }

  document.addEventListener("change", onChange, true);
  document.addEventListener("submit", onSubmit, true);
  const cleanupSearches = watchSearches(here);
  const cleanupOverlays = watchOverlays(here);
  return () => {
    document.removeEventListener("change", onChange, true);
    document.removeEventListener("submit", onSubmit, true);
    cleanupSearches();
    cleanupOverlays();
  };
}

/** Observe a finger changing pages in an existing scroll-snap deck. */
export function watchCarouselSwipe(
  node: HTMLElement,
  feature: string,
  currentIndex: () => number,
) {
  let start: { x: number; y: number; index: number } | undefined;
  let released = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function reset() {
    clearTimeout(timer);
    start = undefined;
    released = false;
  }
  function settle() {
    if (!released || !start) return;
    const delta = currentIndex() - start.index;
    reset();
    if (delta)
      trackControlGesture(feature, {
        kind: "swipe",
        value: delta > 0 ? "left" : "right",
        action: delta > 0 ? "next" : "previous",
      });
  }
  function onStart(event: TouchEvent) {
    reset();
    if (event.touches.length !== 1) return;
    const finger = event.touches[0];
    start = { x: finger.clientX, y: finger.clientY, index: currentIndex() };
  }
  function onScroll() {
    if (!released) return;
    // Fallback for browsers that lack scrollend.
    clearTimeout(timer);
    timer = setTimeout(settle, 180);
  }
  function onEnd(event: TouchEvent) {
    if (!start || !event.changedTouches.length) return;
    const finger = event.changedTouches[0];
    const dx = Math.abs(finger.clientX - start.x);
    if (dx <= 24 || dx <= Math.abs(finger.clientY - start.y)) {
      reset();
      return;
    }
    released = true;
    onScroll();
  }

  node.addEventListener("touchstart", onStart, { passive: true });
  node.addEventListener("touchend", onEnd, { passive: true });
  node.addEventListener("touchcancel", reset, { passive: true });
  node.addEventListener("scroll", onScroll, { passive: true });
  node.addEventListener("scrollend", settle);
  return () => {
    reset();
    node.removeEventListener("touchstart", onStart);
    node.removeEventListener("touchend", onEnd);
    node.removeEventListener("touchcancel", reset);
    node.removeEventListener("scroll", onScroll);
    node.removeEventListener("scrollend", settle);
  };
}
