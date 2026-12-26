"use client";

/**
 * A tab you have been on stays as you left it: its rows, its filters, what
 * you typed and your place on the page are there the moment you come back,
 * while the page reads what is new.
 *
 * Each of the five tabs is drawn into a box of its own and stays mounted when
 * you leave. The box leaves the document, so nothing on another screen (its
 * styles, its measuring, a screen reader) meets it, and React stops its
 * effects, so nothing polls behind your back. Coming back puts the box in
 * place and starts the effects again.
 *
 * - The same address, or the tab's own link: the tab as it was left. Any
 *   other address (a tile that opens a filtered list, a link with a lead)
 *   opens the page anew, so what the link asked for is what you see.
 * - The address the tab was left on returns with it. Not a list that a link or
 *   a tile opened there (data-tab-visit): Back returns to it, and the tab's own
 *   link opens the person's own list.
 * - A tab left with a sheet open, with a part that failed, or with a lead
 *   open over it for another tab, starts afresh: none is a place to come back
 *   to.
 * - Another person, another session or another company: every kept tab goes.
 * - The page the app was opened on is drawn in place, as the server sent it,
 *   and kept like the others once React has taken it over.
 */
import { LayoutRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  NavigationPromisesContext,
  PathParamsContext,
  PathnameContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import {
  Activity,
  useCallback,
  useContext,
  useEffect,
  useInsertionEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";

import {
  keepsAddress,
  offerScroll,
  setKeptTabs,
  tabPlaceOf,
  type TabPlace,
} from "./tab-places";

export type KeptSlot = {
  id: number;
  place: TabPlace;
  url: string;
  /** The page the app was opened on. */
  first?: boolean;
  /** Left on what a link opened, not on the person's own list. */
  visit?: boolean;
};

export type KeptState = {
  pathname: string | null;
  url: string;
  owner: string | null;
  slots: readonly KeptSlot[];
  /** The slot on screen; null: the page is drawn in place. */
  showing: number | null;
  count: number;
};

/** The address as the tabs compare it: no trailing slash (the phone apps'
 *  pages have one), the query as it stands. */
export function addressOf(
  pathname: string | null,
  search: { toString(): string } | string | null,
): string {
  // Written one way, whoever wrote it ("a+b" and "a%20b" are the same words).
  const query =
    typeof search === "string"
      ? new URLSearchParams(search).toString()
      : (search?.toString() ?? "");
  const path = (pathname ?? "").replace(/(.)\/$/, "$1");
  return query ? `${path}?${query}` : path;
}

/** What is kept and what shows after a move, a filter or a new owner. */
export function nextKept(
  state: KeptState,
  to: { pathname: string | null; url: string; owner: string | null },
  /** The shown tab as it is being left: its own address, where the page
   *  changed it by itself, and whether it can come back as it is. */
  left: { url: string | null; whole: boolean; visit?: boolean } = {
    url: null,
    whole: true,
  },
): KeptState {
  const moved = to.pathname !== state.pathname;
  const mine =
    state.owner === to.owner
      ? state.slots
      : state.slots.filter((slot) => slot.id === state.showing);
  const slots = !moved
    ? mine
    : mine.flatMap((slot) => {
        if (slot.id !== state.showing) return [slot];
        if (!left.whole) return [];
        const now = left.url === null ? slot : { ...slot, url: left.url };
        return [
          !!now.visit === !!left.visit ? now : { ...now, visit: left.visit },
        ];
      });
  const at = { pathname: to.pathname, url: to.url, owner: to.owner };
  // The page changed its own address (a filter, a lead opened over it).
  if (!moved)
    return {
      ...state,
      ...at,
      slots:
        to.url === state.url
          ? slots
          : slots.map((slot) =>
              slot.id === state.showing ? { ...slot, url: to.url } : slot,
            ),
    };
  const place = tabPlaceOf(to.pathname);
  if (!place) return { ...state, ...at, slots, showing: null };
  // Another tab: a lead left open over the last one is done with.
  const others = slots.filter(
    (slot) => slot.place === place || keepsAddress(slot.url),
  );
  const known = others.find((slot) => slot.place === place);
  if (
    known &&
    (known.url === to.url ||
      (to.url === place && keepsAddress(known.url) && !known.visit))
  )
    return { ...state, ...at, slots: others, showing: known.id };
  const id = state.count + 1;
  return {
    ...at,
    slots: [
      ...others.filter((slot) => slot.place !== place),
      { id, place, url: to.url },
    ],
    showing: id,
    count: id,
  };
}

// Each kept page's own element while it is on screen.
const boxes = new Map<number, HTMLElement>();

/** What can't come back as it was: a modal (it doesn't outlive leaving the
 *  document), and a screen or a part of it that failed (leaving and opening it
 *  again draws it anew). */
const AFRESH = "dialog[open], [data-screen-failed], [data-section-error]";

/** The tab being left. The first page has no box until React has taken over
 *  the server's HTML: left before that, there is nothing to keep. */
const leaving = (id: number | null) => {
  const box = id === null ? null : boxes.get(id);
  return {
    url: id === null ? null : (addresses.get(id) ?? null),
    whole: box === null || (!!box && !box.querySelector(AFRESH)),
    visit: !!box?.querySelector("[data-tab-visit]"),
  };
};

// The address bar as each kept page last left it. Pages may change it without
// the router (a search typed, a view picked), which then never hears of it.
const addresses = new Map<number, string>();

/** Notes the address bar while a tab shows, whoever changes it. */
function watchAddress(id: number, place: TabPlace): () => void {
  const note = () => {
    const { pathname, search } = window.location;
    if (tabPlaceOf(pathname) !== place) return;
    addresses.set(id, addressOf(pathname, search.slice(1)));
  };
  note();
  const { navigation } = window as Window & { navigation?: EventTarget };
  if (navigation) {
    navigation.addEventListener("currententrychange", note);
    return () => navigation.removeEventListener("currententrychange", note);
  }
  // Where the browser doesn't tell: once what a tap or a key did has settled.
  let timer: number | undefined;
  const soon = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(note, 350);
  };
  document.addEventListener("click", soon, true);
  document.addEventListener("keyup", soon, true);
  return () => {
    window.clearTimeout(timer);
    document.removeEventListener("click", soon, true);
    document.removeEventListener("keyup", soon, true);
  };
}

export function KeptTabs({
  slot,
  owner,
  children,
}: {
  /** The page area's own element, where the shown tab's box goes. */
  slot: RefObject<HTMLElement | null>;
  /** Whose screens these are: person, session and company. */
  owner: string | null;
  children: ReactNode;
}) {
  const layout = useContext(LayoutRouterContext);
  const pathname = useContext(PathnameContext);
  const search = useContext(SearchParamsContext);
  const url = addressOf(pathname, search);
  const [state, setState] = useState<KeptState>(() => {
    const place = layout === null ? null : tabPlaceOf(pathname);
    return {
      pathname,
      url,
      owner,
      slots: place ? [{ id: 1, place, url, first: true }] : [],
      showing: place ? 1 : null,
      count: place ? 1 : 0,
    };
  });
  let now = state;
  if (
    state.pathname !== pathname ||
    state.url !== url ||
    state.owner !== owner
  ) {
    now = nextKept(state, { pathname, url, owner }, leaving(state.showing));
    setState(now);
  }
  const { slots, showing } = now;
  useEffect(() => {
    setKeptTabs(
      slots
        .filter((kept) => keepsAddress(kept.url) && !kept.visit)
        .map((kept) => kept.place),
    );
  }, [slots]);
  useEffect(() => () => setKeptTabs([]), []);
  // The tab's own link brought it back: the address it was left on returns
  // too. The router follows (null: Next keeps its own state on the entry).
  const shown = slots.find((kept) => kept.id === showing);
  const shownId = shown?.id;
  const shownPlace = shown?.place;
  useEffect(() => {
    if (shownId === undefined || shownPlace === undefined) return;
    return watchAddress(shownId, shownPlace);
    // Each new address the router draws is noted too.
  }, [shownId, shownPlace, url]);
  useEffect(() => {
    const here = new Set(slots.map((kept) => kept.id));
    for (const id of addresses.keys()) if (!here.has(id)) addresses.delete(id);
  }, [slots]);
  const owed = shown && shown.url !== url ? shown.url : null;
  useLayoutEffect(() => {
    if (!owed) return;
    // The path as this page has it: the phone apps' end in a slash, and a
    // reload there needs it.
    const { pathname: path } = window.location;
    const query = owed.split("?")[1];
    window.history.replaceState(null, "", query ? `${path}?${query}` : path);
  }, [owed]);
  // Drawn without the App Router (tests, static previews): nothing to keep.
  if (layout === null) return children;
  return (
    <>
      {showing === null ? children : null}
      {slots.map((kept) => {
        const Tab = kept.first ? FirstTab : KeptTab;
        return (
          <Tab
            key={kept.id}
            id={kept.id}
            place={kept.place}
            slot={slot}
            shown={kept.id === showing}
            settled={kept.url === url}
          >
            {children}
          </Tab>
        );
      })}
    </>
  );
}

function newBox(): HTMLElement {
  const box = document.createElement("div");
  box.setAttribute("data-kept-tab", "");
  // No box of its own in the layout: the page is the page area's child.
  box.style.display = "contents";
  return box;
}

/** A modal drawn outside its page's box is hidden with the page, but while it
 *  is open the browser keeps the rest of the screen from answering. It lets
 *  go; its page opens it again when it comes back. */
function closeHiddenModals() {
  for (const dialog of document.querySelectorAll<HTMLDialogElement>(
    "dialog[open]",
  ))
    if (dialog.closest('[style*="display: none"]')) dialog.close?.();
}

type TabProps = {
  id: number;
  place: TabPlace;
  slot: RefObject<HTMLElement | null>;
  shown: boolean;
  /** The router's address is this tab's own again. */
  settled: boolean;
  children: ReactNode;
};

/** The router as a page sees it: away, or until its address is back, it stays
 *  on the address it had. */
function useRouterOf(follows: boolean) {
  const layout = useContext(LayoutRouterContext);
  const pathname = useContext(PathnameContext);
  const search = useContext(SearchParamsContext);
  const params = useContext(PathParamsContext);
  const promises = useContext(NavigationPromisesContext);
  const live = useMemo(
    () => ({ layout, pathname, search, params, promises }),
    [layout, pathname, search, params, promises],
  );
  const [held, setHeld] = useState(live);
  if (follows && held !== live) setHeld(live);
  return follows ? live : held;
}

function AtRouter({
  at,
  children,
}: {
  at: ReturnType<typeof useRouterOf>;
  children: ReactNode;
}) {
  return (
    <LayoutRouterContext.Provider value={at.layout}>
      <PathnameContext.Provider value={at.pathname}>
        <SearchParamsContext.Provider value={at.search}>
          <PathParamsContext.Provider value={at.params}>
            <NavigationPromisesContext.Provider value={at.promises}>
              {children}
            </NavigationPromisesContext.Provider>
          </PathParamsContext.Provider>
        </SearchParamsContext.Provider>
      </PathnameContext.Provider>
    </LayoutRouterContext.Provider>
  );
}

type Spot = readonly [left: number, top: number];

/** Where the page and its own lists were scrolled to, given back on return. */
function useItsPlace(
  box: RefObject<HTMLElement | null>,
  { shown, slot, place }: Pick<TabProps, "shown" | "slot" | "place">,
) {
  const spots = useRef(new Map<Element | Document, Spot>());
  useEffect(() => {
    if (!shown) return;
    const onScroll = ({ target }: Event) => {
      const page = box.current;
      // The next screen's outline stands in and hides this page: the jump to
      // the top that comes with it is not where the person was.
      if (!page?.isConnected || slot.current?.hasAttribute("data-standing-in"))
        return;
      // Nor is a jump made for another address: with Back the browser scrolls
      // to the place it kept for the page before, while this one still shows.
      if (tabPlaceOf(window.location.pathname) !== place) return;
      if (target === document)
        spots.current.set(document, [window.scrollX, window.scrollY]);
      else if (
        target instanceof Element &&
        (page.contains(target) || target.contains(page))
      )
        spots.current.set(target, [target.scrollLeft, target.scrollTop]);
    };
    document.addEventListener("scroll", onScroll, {
      capture: true,
      passive: true,
    });
    return () =>
      document.removeEventListener("scroll", onScroll, { capture: true });
  }, [shown, box, slot, place]);
  // Only a tab that has been away has a place to give back.
  const away = useRef(false);
  useLayoutEffect(() => {
    if (!shown) {
      away.current = true;
      closeHiddenModals();
      return;
    }
    if (away.current) {
      // As it was when it was left, whatever scrolls while it is put back.
      const left = new Map(spots.current);
      offerScroll(() => {
        if (!box.current?.isConnected) return;
        for (const [target, [x, y]] of left)
          if (target instanceof Element && target.isConnected)
            target.scrollTo({ left: x, top: y, behavior: "instant" });
        const [x, y] = left.get(document) ?? [0, 0];
        window.scrollTo({ left: x, top: y, behavior: "instant" });
      });
    }
    away.current = false;
  }, [shown, box]);
}

function KeptTab({ id, place, slot, shown, settled, children }: TabProps) {
  const [made] = useState(newBox);
  const box = useRef<HTMLElement | null>(null);
  const at = useRouterOf(shown && settled);
  // With the other changes to the page, before anything measures it.
  useInsertionEffect(() => {
    if (!shown) return;
    box.current = made;
    slot.current?.appendChild(made);
    boxes.set(id, made);
    return () => {
      boxes.delete(id);
      made.remove();
    };
  }, [shown, slot, made, id]);
  useItsPlace(box, { shown, slot, place });
  return (
    <Activity mode={shown ? "visible" : "hidden"}>
      {createPortal(<AtRouter at={at}>{children}</AtRouter>, made)}
    </Activity>
  );
}

/** No box of its own in the layout: the page is the page area's child. */
const NO_BOX = { display: "contents" } as const;

/**
 * The page the app was opened on. Its HTML came from the server, so its box is
 * drawn where it stands. React put it there and must find everything it put
 * where it left it: that is the outer element, which stays; the box in it is
 * taken out and put back by hand, as the other tabs' boxes are.
 */
function FirstTab({ id, place, slot, shown, settled, children }: TabProps) {
  const holder = useRef<HTMLDivElement | null>(null);
  const box = useRef<HTMLElement | null>(null);
  const at = useRouterOf(shown && settled);
  const known = useCallback(
    (node: HTMLDivElement | null) => {
      // React lets go of it while it is hidden; it is still this page's box.
      if (!node) return;
      box.current = node;
      boxes.set(id, node);
    },
    [id],
  );
  useInsertionEffect(() => {
    if (!shown) return;
    const page = box.current;
    if (page && page.parentNode !== holder.current)
      holder.current?.appendChild(page);
    return () => {
      boxes.delete(id);
      box.current?.remove();
    };
  }, [shown, id]);
  useItsPlace(box, { shown, slot, place });
  return (
    <div ref={holder} style={NO_BOX}>
      <Activity mode={shown ? "visible" : "hidden"}>
        <div ref={known} data-kept-tab="" style={NO_BOX}>
          <AtRouter at={at}>{children}</AtRouter>
        </div>
      </Activity>
    </div>
  );
}
