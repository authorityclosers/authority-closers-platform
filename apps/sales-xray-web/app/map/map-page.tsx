"use client";

/**
 * The map, /reports/map (owner, 26 Dec 2026: a real globe, a real map of India,
 * as smooth as the maps people know). From the globe to India, a state, a city
 * and its lanes, with what this company has on it: leads, customers, which of
 * them an ad brought, other companies, and how many people live where. Far out
 * places are one coin with a number; near they part. A tap opens a place on the
 * slab below. What is not known is said there, never put on the map.
 */
import {
  Building2,
  ChevronRight,
  Compass,
  Globe2,
  MapPinned,
  Megaphone,
  Minus,
  Mountain,
  Plus,
  Store,
  Trophy,
  UsersRound,
  WifiOff,
  X,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from "react";

import { AcquisitionShell } from "../acquisition-shell";
import { brainWho } from "../ask-dipak/brain-kept";
import { AdMark } from "../campaigns/ad-mark";
import { NO_REPLY } from "../leads/lists/lists";
import type { MarketOn, Rival } from "../market/market-client";
import { MARKET_HREF } from "../market/market-on";
import {
  farWords,
  gapWords,
  priceWords,
  sourceWords,
} from "../market/market-words";
import { useThemeNow } from "../market/theme-now";
import { SignedOutWelcome } from "../shell/signed-out-welcome";
import { useDesk } from "../ui/desk";
import { DidntLoad } from "../ui/didnt-load";
import { Avatar, PageHeader } from "../ui/kit";
import { Slide } from "../ui/one/one";
import { readPhone, stillReason } from "../welcome/model/fallback";
import { useWorkspaceAccess } from "../workspace-access";
import { FlatIndia } from "./flat-india";
import type { LeadMap, PeopleKind, Place } from "./map-client";
import { CENSUS, STATES } from "./map-facts";
import type { Picked, Scene, Shown, View } from "./map-scene";
import { MapTray, type Stand } from "./map-tray";
import {
  byState,
  count,
  crowd,
  FAR,
  inLens,
  kindOf,
  LENS_WORDS,
  many,
  NEAR,
  ofLens,
  shownOf,
  spotWords,
  STAGE_WORDS,
  type Lens,
} from "./map-words";
import { useLeadMap, useOthers, usePeople, type Read } from "./use-map-data";
import styles from "./map-page.module.css";

const TITLE = "Map";
const BACK = { href: "/reports", label: "Results" };
const SEEN = "sx-map-seen";
const ICONS: Readonly<Record<Lens, LucideIcon>> = {
  leads: UsersRound,
  customers: Trophy,
  ads: Megaphone,
  others: Store,
  market: Building2,
};

function Frame({
  authenticated,
  loading,
  children,
}: {
  authenticated: boolean;
  loading?: boolean;
  children: ReactNode;
}) {
  return (
    <AcquisitionShell
      authenticated={authenticated}
      loading={loading}
      active="dashboard"
      pageName={TITLE}
    >
      <div className={styles.pageHead}>
        <PageHeader
          title={TITLE}
          titleInBar
          back={BACK}
          data-sx-feature="map_page_back"
        />
      </div>
      {children}
    </AcquisitionShell>
  );
}

/** The page's own shape while it is read: the globe, and the slab below it. */
function Ghost({ slab = false }: { slab?: boolean }) {
  return (
    <>
      <div className={styles.ghost} aria-hidden="true">
        <i />
      </div>
      {slab ? (
        <div className={styles.ghostSlab} aria-hidden="true">
          <i />
          <i />
          <i />
        </div>
      ) : null}
    </>
  );
}
export function MapSkeleton() {
  return (
    <Frame authenticated={false} loading>
      <div className={styles.page} aria-busy="true" aria-label="Loading">
        <Ghost slab />
      </div>
    </Frame>
  );
}

function Row({
  name,
  note,
  value,
  lead,
  feature,
  onClick,
}: {
  name: string;
  note?: string;
  value?: string;
  lead?: ReactNode;
  feature: string;
  onClick: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        className={styles.row}
        onClick={onClick}
        data-sx-feature={feature}
      >
        {lead}
        <span className={styles.rowText}>
          <strong>
            <Slide>{name}</Slide>
          </strong>
          {note ? <small>{note}</small> : null}
        </span>
        {value ? <b>{value}</b> : null}
        <ChevronRight size={18} strokeWidth={2.4} aria-hidden="true" />
      </button>
    </li>
  );
}

const PLACE_TABS: readonly (readonly [PeopleKind, string])[] = [
  ["leads", "Leads"],
  ["customers", "Customers"],
  ["ads", "From ads"],
];

function PlacePeople({
  place,
  kind,
  onKind,
  ads,
}: {
  place: Place;
  kind: PeopleKind;
  onKind: (kind: PeopleKind) => void;
  ads: boolean;
}) {
  const { read, more, again, loading } = usePeople(place.key, kind);
  const waiting = Math.min(5, Math.max(1, ofLens(place, kind)));
  return (
    <>
      <div className={styles.figures} role="tablist" aria-label="Who is here">
        {PLACE_TABS.filter(([key]) => key !== "ads" || ads).map(
          ([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={kind === key}
              data-tone={key}
              data-sx-feature={`map_place_${key}`}
              onClick={() => onKind(key)}
            >
              <b>{count(ofLens(place, key))}</b>
              <span>{label}</span>
            </button>
          ),
        )}
      </div>
      {read.at === "failed" ? (
        <DidntLoad what="These people" onRetry={again} />
      ) : read.at === "reading" ? (
        <ul className={styles.rows} aria-busy="true" aria-label="Loading">
          {Array.from({ length: waiting }, (_, n) => (
            <li key={n} className={styles.rowGhost}>
              <i />
              <span />
            </li>
          ))}
        </ul>
      ) : read.is.people.length ? (
        <>
          <ul className={styles.rows}>
            {read.is.people.map((one) => (
              <li key={one.lead_id}>
                <Link
                  className={styles.row}
                  href={`/leads?lead=${encodeURIComponent(one.lead_id)}`}
                  prefetch={false}
                  data-sx-feature="map_lead_open"
                >
                  <Avatar name={one.name} size={40} />
                  <span className={styles.rowText}>
                    <strong>
                      <Slide>{one.name}</Slide>
                    </strong>
                    <small>
                      {[
                        one.typed ?? one.company,
                        one.no_reply ? NO_REPLY : STAGE_WORDS[one.stage],
                        one.owner_name,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </small>
                  </span>
                  {one.ad ? <AdMark platform={one.ad} size={26} /> : null}
                  <ChevronRight
                    size={18}
                    strokeWidth={2.4}
                    aria-hidden="true"
                  />
                </Link>
              </li>
            ))}
          </ul>
          {read.is.next !== null ? (
            <button
              type="button"
              className={styles.more}
              onClick={more}
              disabled={loading}
              data-sx-feature="map_people_more"
            >
              {loading ? "Loading" : `Show more of ${count(read.is.total)}`}
            </button>
          ) : null}
        </>
      ) : (
        <p className={styles.note}>
          {kind === "customers"
            ? `Nobody in ${place.name} has bought yet.`
            : kind === "ads"
              ? `No ad has brought anyone from ${place.name}.`
              : `No open lead in ${place.name}.`}
        </p>
      )}
    </>
  );
}

function OtherCompany({ one, market }: { one: Rival; market: MarketOn }) {
  const gap = gapWords(one, market.asks?.price ?? null);
  return (
    <div className={styles.other}>
      <p className={styles.price}>
        {one.price ? priceWords(one.price) : "No price found"}
      </p>
      {one.price && gap ? <p className={styles.gap}>{gap}</p> : null}
      <dl>
        <div>
          <dt>Where</dt>
          <dd>{farWords(one, true) || "Not known"}</dd>
        </div>
        <div>
          <dt>On the map</dt>
          <dd>{spotWords(one)}</dd>
        </div>
        <div>
          <dt>On your calls</dt>
          <dd>
            {one.named ? `Named on ${many(one.named, "call")}` : "Never named"}
          </dd>
        </div>
        <div>
          <dt>Found on</dt>
          <dd>
            {(one.price?.source ?? one.source).url ? (
              <a
                href={(one.price?.source ?? one.source).url}
                target="_blank"
                rel="noreferrer nofollow"
                data-sx-feature="map_source_open"
              >
                {sourceWords(one.price?.source ?? one.source)}
              </a>
            ) : (
              sourceWords(one.price?.source ?? one.source)
            )}
          </dd>
        </div>
      </dl>
      <Link
        className={styles.more}
        href={MARKET_HREF}
        prefetch={false}
        data-sx-feature="map_market_open"
      >
        Prices, news and what to say
      </Link>
    </div>
  );
}

/** What is known and not on the map, in one place, at the list's end. */
function Missing({ map }: { map: LeadMap }) {
  if (!map.without && !map.unplaced) return null;
  return (
    <div className={styles.missing}>
      <h3>Not on the map</h3>
      {map.without ? (
        <p>{many(map.without, "person", "people")} without a city</p>
      ) : null}
      {map.unplaced ? (
        <p>
          {count(map.unplaced)} with a city we can’t place:{" "}
          {map.unplaced_most.map((one) => `“${one.typed}”`).join(", ")}
        </p>
      ) : null}
    </div>
  );
}

function Sources({ flat }: { flat: boolean }) {
  return (
    <p className={styles.sources}>
      India’s borders: Survey of India. World: Natural Earth. Places: GeoNames
      and OpenStreetMap. {flat ? "" : "Streets: OpenFreeMap © OpenMapTiles. "}
      People: Census of India 2011, the last one published.
    </p>
  );
}

export function MapView({
  read,
  market,
  onAgain,
  flat: askedFlat = false,
}: {
  read: Read<LeadMap>;
  market: MarketOn | null;
  onAgain: () => void;
  /** Drawn flat from the start (a test of the calm way). */
  flat?: boolean;
}) {
  const desk = useDesk();
  const theme = useThemeNow();
  const host = useRef<HTMLDivElement>(null);
  const scene = useRef<Scene | null>(null);
  const compass = useRef<SVGSVGElement>(null);
  const [live, setLive] = useState<"waiting" | "live" | "flat">("waiting");
  const [canLive, setCanLive] = useState(false);
  /** How often a person asked for the live map, and whether it broke off. */
  const [asked, setAsked] = useState(0);
  const [broke, setBroke] = useState(false);
  // From Your market it opens on the rivals. The server draws it on leads.
  const rivals = useSyncExternalStore(never, askedRivals, () => false);
  const [picked, setLens] = useState<Lens | null>(null);
  const lens = picked ?? (rivals ? "others" : "leads");
  const [chosen, setChosen] = useState<Picked>(null);
  const [kind, setKind] = useState<PeopleKind>("leads");
  const [stand, setStand] = useState<Stand>("low");
  // What stands on the map follows it by itself: the slab isn't drawn again.
  const [seen] = useState(seeing);

  const map = read.at === "here" ? read.is : null;
  const places = useMemo(
    () => new Map(map?.places.map((one) => [one.key, one])),
    [map],
  );
  const shown = useMemo(
    () => (map ? shownOf(map, market, lens) : null),
    [map, market, lens],
  );

  // ---- The live map ----
  const latest = useRef({ shown, chosen, kind, lens, places });
  useEffect(() => {
    latest.current = { shown, chosen, kind, lens, places };
  });
  const covered = useRef(110);
  const below = useRef(0);
  const roomNow = useCallback(() => {
    const wide = window.matchMedia("(min-width: 900px)").matches;
    return wide
      ? { top: 84, bottom: 24, left: 408, right: 72 }
      : {
          top: 124,
          bottom: below.current + covered.current + 12,
          left: 10,
          right: 10,
        };
  }, []);

  const pick = useCallback((picked: Picked) => {
    setChosen(picked);
    const now = latest.current;
    if (picked?.kind === "place") {
      const place = now.places.get(picked.key);
      if (place) setKind(kindOf(now.lens, place));
    }
    setStand((was) => (picked ? (was === "low" ? "half" : was) : "low"));
  }, []);

  useEffect(() => {
    const box = host.current;
    if (!box) return;
    const phone = readPhone();
    const why = askedFlat ? "no-webgl" : stillReason(phone);
    const can = phone.webgl && !askedFlat;
    const calm = why === "save-data" || why === "slow-connection";
    if (!can || (calm && !asked)) {
      const wait = window.setTimeout(() => {
        setCanLive(can);
        setLive("flat");
      });
      return () => window.clearTimeout(wait);
    }
    let gone = false;
    let lost = false;
    const flatAgain = () => {
      if (gone || lost) return;
      lost = true;
      scene.current?.stop();
      scene.current = null;
      setBroke(true);
      setLive("flat");
    };
    let known = phone.reducedMotion;
    try {
      known ||= sessionStorage.getItem(SEEN) === "1";
    } catch {
      // Private windows may refuse: the globe turns to India again.
    }
    import("./map-scene")
      .then(({ startScene }) =>
        startScene({
          host: box,
          room: roomNow(),
          still: phone.reducedMotion,
          small: why === "small-phone" || why === "found-slow",
          from: known ? "india" : "globe",
          onPick: pick,
          onView: (view) => seen.set({ view }),
          onTurn: (bearing) =>
            compass.current?.style.setProperty(
              "transform",
              `rotate(${-bearing - 45}deg)`,
            ),
          onStreets: (streets) => seen.set({ streets }),
          onLost: flatAgain,
        }),
      )
      .then((made) => {
        // WebGL can be lost while the first layers are still loading.
        if (gone || lost) return made.stop();
        scene.current = made;
        if (latest.current.shown) made.show(latest.current.shown);
        if (lost) return;
        setLive("live");
        made.india();
        try {
          sessionStorage.setItem(SEEN, "1");
        } catch {
          // As above.
        }
      })
      .catch(flatAgain);
    return () => {
      gone = true;
      scene.current?.stop();
      scene.current = null;
    };
  }, [asked, askedFlat, pick, roomNow, seen]);

  useEffect(() => {
    if (shown) scene.current?.show(shown);
  }, [shown]);
  useEffect(() => {
    scene.current?.repaint();
  }, [theme]);
  useEffect(() => {
    scene.current?.pad(roomNow());
  }, [desk, roomNow]);
  const onRoom = useCallback(
    (pixels: number, bar: number) => {
      if (
        Math.abs(pixels - covered.current) + Math.abs(bar - below.current) <
        2
      )
        return;
      covered.current = pixels;
      below.current = bar;
      host.current?.parentElement?.style.setProperty(
        "--covered",
        `${pixels}px`,
      );
      scene.current?.pad(roomNow());
    },
    [roomNow],
  );

  // Opened from Your market: to the rivals, once both are there.
  const came = useRef(true);
  useEffect(() => {
    const now = scene.current;
    if (picked) came.current = false;
    if (!came.current || !rivals || !now || !shown?.tags.length) return;
    came.current = false;
    nearRivals(now, shown);
  }, [live, picked, rivals, shown]);

  // On a narrow phone the chosen one may stand off the row's end.
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const one = row.current?.querySelector<HTMLElement>("[aria-pressed=true]");
    if (one && row.current)
      row.current.scrollLeft =
        one.offsetLeft + one.offsetWidth / 2 - row.current.clientWidth / 2;
  }, [lens]);

  // Where the map looks follows what was chosen.
  useEffect(() => {
    const now = scene.current;
    if (!now) return;
    now.choose({ state: chosen?.kind === "state" ? chosen.state : undefined });
    if (chosen?.kind === "place") {
      const place = latest.current.places.get(chosen.key);
      if (place) now.to(place, Math.max(9.8, Math.min(12, now.view().zoom)));
    } else if (chosen?.kind === "other") {
      const one = latest.current.shown?.tags.find(({ id }) => id === chosen.id);
      if (one) now.to(one, Math.max(11.6, now.view().zoom));
    }
  }, [chosen, live]);
  const openState = (state: number) => {
    pick({ kind: "state", state });
    const inside = [...places.values()].filter((one) => one.state === state);
    if (inside.length > 1) scene.current?.fit(inside);
    else if (inside[0]) scene.current?.to(inside[0], 7);
  };

  const change = (next: Lens) => {
    setLens(next);
    setChosen(null);
    const now = scene.current;
    if (!now || !map) return;
    const near = shownOf(map, market, next);
    if (next === "others" && near.tags.length) nearRivals(now, near);
    else if (lens === "others") {
      if (now.view().tilted) now.tilt(false);
      now.india();
    }
  };

  const lenses = (["leads", "customers", "ads", "others", "market"] as const)
    // Who is not told which ad brought whom gets no empty button for it.
    .filter((one) => one !== "ads" || map?.shows_ads)
    .filter((one) => one !== "others" || market || map?.shows_ads);

  // ---- What the slab says ----
  const place = chosen?.kind === "place" ? places.get(chosen.key) : undefined;
  const other =
    chosen?.kind === "other"
      ? market?.rivals.find((one) => one.id === chosen.id)
      : undefined;
  const state = chosen?.kind === "state" ? chosen.state : 0;
  const rows = map ? byState(map.places, lens) : [];
  const own = map ? inLens(map.places, lens) : [];
  const total = own.reduce((sum, one) => sum + ofLens(one, lens), 0);
  const facts = STATES[state];
  const inState = own.filter((one) => one.state === state);

  const placeRows = (list: readonly Place[]) =>
    list.map((one) => (
      <Row
        key={one.key}
        name={one.name}
        note={
          lens === "leads" && one.interested
            ? `${count(one.interested)} interested`
            : lens === "ads" && one.meta && one.google
              ? `Meta ${count(one.meta)} · Google ${count(one.google)}`
              : undefined
        }
        value={count(ofLens(one, lens))}
        feature="map_place_open"
        onClick={() => pick({ kind: "place", key: one.key })}
      />
    ));

  let head: ReactNode;
  let body: ReactNode = null;
  const title = (name: string, note: string) => (
    <div className={styles.about}>
      <span>
        <h2>
          <Slide>{name}</Slide>
        </h2>
        <p>{note}</p>
      </span>
      <button
        type="button"
        className={styles.close}
        aria-label={`Close ${name}`}
        data-sx-feature="map_choice_close"
        onClick={() => pick(null)}
      >
        <X size={20} strokeWidth={2.4} aria-hidden="true" />
      </button>
    </div>
  );
  const hero = (figure: string, words: string) => (
    <div className={styles.about}>
      <span className={styles.hero}>
        <h2>{figure}</h2>
        <p>{words}</p>
      </span>
    </div>
  );
  if (read.at === "failed") {
    head = hero("The map", "Here without your leads for now");
    body = <DidntLoad what="Your leads on the map" onRetry={onAgain} />;
  } else if (!map) {
    head = (
      <div className={styles.about} aria-busy="true">
        <span className={styles.heroGhost} />
      </div>
    );
    body = (
      <ul className={styles.rows} aria-label="Loading">
        {[0, 1, 2, 3].map((n) => (
          <li key={n} className={styles.rowGhost}>
            <i />
            <span />
          </li>
        ))}
      </ul>
    );
  } else if (place) {
    head = title(
      place.name,
      [
        STATES[place.state]?.name ?? place.country,
        market && nearWords(place, market),
      ]
        .filter(Boolean)
        .join(" · "),
    );
    body = (
      <PlacePeople
        key={place.key}
        place={place}
        kind={kind}
        onKind={setKind}
        ads={map.shows_ads}
      />
    );
  } else if (other && market) {
    head = title(other.name, other.area || "Area not known");
    body = <OtherCompany one={other} market={market} />;
  } else if (facts) {
    const here = [...places.values()].filter((one) => one.state === state);
    const mine = here.reduce((sum, one) => sum + ofLens(one, "market"), 0);
    head = title(
      facts.name,
      lens === "market"
        ? `${crowd(facts.people)} people`
        : inState.length
          ? `${count(inState.reduce((sum, one) => sum + ofLens(one, lens), 0))} ${LENS_WORDS[lens].toLowerCase()}`
          : `No ${lens === "ads" ? "lead from an ad" : lens === "others" ? "rival known" : lens} here yet`,
    );
    body = (
      <>
        <dl className={styles.facts}>
          <div>
            <dt>People</dt>
            <dd>{crowd(facts.people)}</dd>
          </div>
          <div>
            <dt>In towns</dt>
            <dd>
              {facts.towns === null
                ? "Not given"
                : `${Math.round((100 * facts.towns) / facts.people)}%`}
            </dd>
          </div>
          <div>
            <dt>For each of yours</dt>
            <dd>
              {mine ? crowd(Math.round(facts.people / mine)) : "None yet"}
            </dd>
          </div>
        </dl>
        <p className={styles.small}>{CENSUS}</p>
        {here.length ? (
          <ul className={styles.rows}>
            {placeRows(
              lens === "others" || lens === "market"
                ? inLens(here, "market")
                : inState,
            )}
          </ul>
        ) : null}
      </>
    );
  } else if (lens === "market") {
    head = hero(crowd(1_210_568_112), `people in India, ${CENSUS}`);
    body = (
      <ul className={styles.rows}>
        {Object.entries(STATES)
          .sort(([, one], [, two]) => two.people - one.people)
          .map(([key, one]) => {
            const mine = byState(map.places, "market").find(
              (row) => row.state === Number(key),
            );
            return (
              <Row
                key={key}
                name={one.name}
                note={
                  mine
                    ? [
                        mine.leads && many(mine.leads, "lead"),
                        mine.customers && many(mine.customers, "customer"),
                      ]
                        .filter(Boolean)
                        .join(" · ")
                    : "Nobody of yours yet"
                }
                value={crowd(one.people)}
                feature="map_state_open"
                onClick={() => openState(Number(key))}
              />
            );
          })}
      </ul>
    );
  } else if (lens === "others") {
    const placed = market?.rivals.filter((one) => one.spot) ?? [];
    head = market?.rivals.length
      ? hero(
          count(market.rivals.length),
          `${market.rivals.length === 1 ? "rival" : "rivals"} near ${market.asks?.city ?? "you"}`,
        )
      : hero("No rivals yet", "Nobody has been looked up for you");
    body = market?.rivals.length ? (
      <>
        <ul className={styles.rows}>
          {market.rivals.map((one) => (
            <Row
              key={one.id}
              name={one.name}
              note={[farWords(one), one.spot ? "" : "not on the map"]
                .filter(Boolean)
                .join(" · ")}
              value={one.price ? priceWords(one.price) : "No price"}
              feature="map_other_open"
              onClick={() => pick({ kind: "other", id: one.id })}
            />
          ))}
        </ul>
        {placed.length < market.rivals.length ? (
          <p className={styles.small}>
            {many(market.rivals.length - placed.length, "company", "companies")}{" "}
            not on the map: the place isn’t known
          </p>
        ) : null}
      </>
    ) : (
      <p className={styles.note}>
        {market
          ? "They stand here once your market has been looked up."
          : "Looking up rivals isn’t on for your company yet."}
      </p>
    );
  } else {
    const none = lens === "customers" ? map.customers : map.leads;
    head = own.length
      ? hero(
          count(total),
          `${lens === "ads" ? "from ads" : lens === "leads" ? (total === 1 ? "open lead" : "open leads") : total === 1 ? "customer" : "customers"} in ${many(own.length, "place")}`,
        )
      : lens === "ads"
        ? hero("None from ads", "No ad has brought a lead with a city")
        : none
          ? hero(count(none), "none with a city we can place")
          : hero(
              lens === "customers" ? "No customers yet" : "No leads yet",
              lens === "customers"
                ? "Each one you win lands on its city"
                : "Each new lead lands on its city",
            );
    body = (
      <>
        {rows.length > 2 ? (
          <ul className={styles.rows}>
            {rows.map((row) => (
              <Row
                key={row.state}
                name={row.name}
                note={row.places
                  .filter((one) => ofLens(one, lens))
                  .slice(0, 3)
                  .map((one) => one.name)
                  .join(", ")}
                value={count(row.n)}
                feature="map_state_open"
                onClick={() => openState(row.state)}
              />
            ))}
            {placeRows(own.filter((one) => !one.state))}
          </ul>
        ) : own.length ? (
          <ul className={styles.rows}>{placeRows(own)}</ul>
        ) : (
          <Link
            className={styles.more}
            href="/leads"
            prefetch={false}
            data-sx-feature="map_leads_open"
          >
            Open your leads
          </Link>
        )}
        {lens === "ads" ? (
          <p className={styles.small}>
            Meta and Google don’t tell what an ad cost in one place
          </p>
        ) : (
          <Missing map={map} />
        )}
      </>
    );
  }

  const about = place?.key ?? other?.id ?? (state || lens);
  return (
    <div
      className={styles.page}
      data-map={live}
      data-lens={lens}
      data-stand={stand}
    >
      <div ref={host} className={styles.canvas} />
      {live === "waiting" ? <Ghost /> : null}
      {live === "flat" ? (
        <FlatIndia
          shown={shown}
          chosen={state}
          onPlace={(key) => pick({ kind: "place", key })}
          onState={(id) => pick({ kind: "state", state: id })}
        />
      ) : null}

      <div
        ref={row}
        className={styles.lenses}
        role="group"
        aria-label="What the map shows"
      >
        {lenses.map((one) => {
          const Icon = ICONS[one];
          return (
            <button
              key={one}
              type="button"
              aria-pressed={lens === one}
              data-tone={one}
              data-sx-feature={`map_lens_${one}`}
              onClick={() => change(one)}
            >
              <Icon size={17} strokeWidth={2.3} aria-hidden="true" />
              {LENS_WORDS[one]}
            </button>
          );
        })}
      </div>

      {live === "live" ? (
        <OnTheMap seen={seen} scene={scene} compass={compass} desk={desk} />
      ) : null}
      {live === "flat" && (broke || (canLive && !asked)) ? (
        <button
          type="button"
          className={styles.said}
          data-sx-feature="map_live_open"
          onClick={() => {
            setLive("waiting");
            setBroke(false);
            setAsked((times) => times + 1);
          }}
        >
          <Globe2 size={17} strokeWidth={2.2} aria-hidden="true" />
          {broke ? "Try the live map again" : "Open the live map"}
        </button>
      ) : null}
      <Credit seen={seen} live={live === "live"} />
      <MapTray
        // Not loaded: its way to try again is never hidden below.
        stand={read.at === "failed" && stand === "low" ? "half" : stand}
        onStand={setStand}
        onRoom={onRoom}
        label="On the map"
        head={head}
        scrollKey={String(about)}
        always={desk}
      >
        {body}
        {read.at === "here" && !place && !other ? (
          <Sources flat={live === "flat"} />
        ) : null}
      </MapTray>
    </div>
  );
}

type Seen = Readonly<{ view: View; streets: boolean | null }>;
/** What the live map says of itself, told to those who draw it and nobody else. */
function seeing() {
  let now: Seen = {
    view: { zoom: 3, bearing: 0, turned: false, tilted: false },
    streets: null,
  };
  const listeners = new Set<() => void>();
  return {
    get: () => now,
    set(next: Partial<Seen>) {
      now = { ...now, ...next };
      listeners.forEach((listener) => listener());
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
type Seeing = ReturnType<typeof seeing>;
const useSeen = (seen: Seeing) =>
  useSyncExternalStore(seen.subscribe, seen.get, seen.get);

/** The keys at the right, and what the map has to say: no streets just now. */
function OnTheMap({
  seen,
  scene,
  compass,
  desk,
}: {
  seen: Seeing;
  scene: RefObject<Scene | null>;
  compass: RefObject<SVGSVGElement | null>;
  desk: boolean;
}) {
  const { view, streets } = useSeen(seen);
  const far = view.zoom < FAR;
  return (
    <>
      <div className={styles.keys}>
        <button
          type="button"
          aria-label={far ? "Show India" : "Show the globe"}
          data-sx-feature="map_globe_toggle"
          onClick={() =>
            far ? scene.current?.india() : scene.current?.globe()
          }
        >
          {far ? (
            <MapPinned size={21} strokeWidth={2.1} aria-hidden="true" />
          ) : (
            <Globe2 size={21} strokeWidth={2.1} aria-hidden="true" />
          )}
        </button>
        <button
          type="button"
          aria-label="Tilt the map"
          aria-pressed={view.tilted}
          data-sx-feature="map_tilt_toggle"
          onClick={() => scene.current?.tilt(!view.tilted)}
        >
          <Mountain size={21} strokeWidth={2.1} aria-hidden="true" />
        </button>
        {view.turned ? (
          <button
            type="button"
            aria-label="North up"
            data-sx-feature="map_north"
            onClick={() => scene.current?.north()}
          >
            <Compass
              ref={compass}
              size={21}
              strokeWidth={2.1}
              aria-hidden="true"
              style={{ transform: `rotate(${-view.bearing - 45}deg)` }}
            />
          </button>
        ) : null}
        {desk ? (
          <>
            <button
              type="button"
              aria-label="Closer"
              data-sx-feature="map_zoom_in"
              onClick={() => scene.current?.near(1)}
            >
              <Plus size={21} strokeWidth={2.1} aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label="Further"
              data-sx-feature="map_zoom_out"
              onClick={() => scene.current?.near(-1)}
            >
              <Minus size={21} strokeWidth={2.1} aria-hidden="true" />
            </button>
          </>
        ) : null}
      </div>
      {streets === false && view.zoom > NEAR ? (
        <button
          type="button"
          className={styles.said}
          data-sx-feature="map_streets_again"
          onClick={() => scene.current?.streets()}
        >
          <WifiOff size={16} strokeWidth={2.3} aria-hidden="true" />
          Load the streets
        </button>
      ) : null}
    </>
  );
}

/** Whose map it is, wherever theirs is drawn. */
function Credit({ seen, live }: { seen: Seeing; live: boolean }) {
  const near = useSeen(seen).view.zoom > NEAR;
  return (
    <p className={styles.credit}>
      {live && near ? (
        <>
          <a
            href="https://openmaptiles.org/"
            target="_blank"
            rel="noreferrer"
            data-sx-feature="map_credit_open"
          >
            OpenFreeMap © OpenMapTiles
          </a>{" "}
          <a
            href="https://www.openstreetmap.org/copyright"
            target="_blank"
            rel="noreferrer"
            data-sx-feature="map_credit_open"
          >
            Data from OpenStreetMap
          </a>
        </>
      ) : (
        "Survey of India · Natural Earth"
      )}
    </p>
  );
}

/** The rivals round his own place, tilted where their prices stand tall. */
const nearRivals = (scene: Scene, { home, tags }: Shown) =>
  scene.fit(
    home ? [home, ...tags] : tags,
    tags.some((one) => one.tall !== null),
  );

const never = () => () => {};
const askedRivals = () =>
  new URLSearchParams(window.location.search).get("show") === "rivals";

/** "3 rivals here": the other companies known in this city. */
function nearWords(place: Place, market: MarketOn): string {
  const here = market.rivals.filter((one) => one.spot?.city === place.name);
  return here.length ? `${many(here.length, "rival")} here` : "";
}

function Mine({ who }: { who: string | null }) {
  const [read, again] = useLeadMap(true, who);
  const market = useOthers(true, who);
  return <MapView read={read} market={market} onAgain={again} />;
}

export function MapRoute() {
  const access = useWorkspaceAccess();
  if (access?.authenticated === true && access.status === "ready") {
    const who = brainWho(access.context);
    return (
      <Frame authenticated>
        <Mine key={who ?? "none"} who={who} />
      </Frame>
    );
  }
  const loading =
    !access || access.authenticated === null || access.status === "loading";
  return loading ? (
    <MapSkeleton />
  ) : (
    <Frame authenticated={access.authenticated === true}>
      <SignedOutWelcome
        title="Sign in to see your map"
        text="Where your leads and customers are, from the globe to the lane."
      />
    </Frame>
  );
}
