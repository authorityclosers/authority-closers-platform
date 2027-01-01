"use client";

/**
 * Your market, /reports/market (owner, 26 Dec 2026): who else sells this near
 * me and at what price, what changed in my trade this week, and what to say
 * when a customer names them. On a phone one of the three at a time; on a
 * computer all three. Every fact opens the page it stands on and says the day;
 * what has no source is not here. Owners and admins change it, managers read.
 */
import { MapPinned, Pencil, RotateCw } from "lucide-react";
import Link from "next/link";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { AcquisitionShell } from "../acquisition-shell";
import { brainWho } from "../ask-dipak/brain-kept";
import { MAP_HREF, RIVALS } from "../map/map-href";
import { SignedOutWelcome } from "../shell/signed-out-welcome";
import { DidntLoad } from "../ui/didnt-load";
import { PageHeader, Segmented } from "../ui/kit";
import { Sheet } from "../ui/sheet";
import { useWorkspaceAccess } from "../workspace-access";
import { AsksForm } from "./asks-form";
import { MarketBoard } from "./market-board";
import {
  lookAgain,
  MarketError,
  readMarket,
  saveAsks,
  type Market,
  type MarketOn,
} from "./market-client";
import { heardMarket } from "./market-on";
import {
  AddRival,
  InFront,
  Ladder,
  SayCard,
  ThisWeek,
  WriteCard,
  type Change,
} from "./market-parts";
import { against, byPrice, dayWords } from "./market-words";
import styles from "./market-page.module.css";

const TITLE = "Your market";
const BACK = { href: "/dashboard", label: "Home" };
type View = "near" | "week" | "say";
const VIEWS: { key: View; label: string }[] = [
  { key: "near", label: "Nearby" },
  { key: "week", label: "This week" },
  { key: "say", label: "Say this" },
];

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
          data-sx-feature="market_page_back"
        />
      </div>
      {children}
    </AcquisitionShell>
  );
}

/** The page's own shape while it is read. */
function Outline() {
  return (
    <div className={styles.page} aria-busy="true" aria-label="Loading">
      <div className={styles.waitTabs} />
      <div className={styles.waitDisc}>
        <i />
      </div>
      <div className={styles.waitSlab} />
    </div>
  );
}
export function MarketSkeleton() {
  return (
    <Frame authenticated={false} loading>
      <Outline />
    </Frame>
  );
}

/** The one that asks less than you and is nearest to your price: the name you
 *  hear on the phone. Else the lowest. */
function firstOf(market: MarketOn): string | null {
  const ours = market.asks?.price ?? null;
  const row = byPrice(market.rivals, ours);
  const less = row.filter((rival) => against(rival, ours) === "less");
  return (less.at(-1) ?? row[0])?.id ?? null;
}

export function MarketView({
  market,
  onMarket,
}: {
  market: MarketOn;
  onMarket: (next: MarketOn) => void;
}) {
  const [view, setView] = useState<View>("near");
  const [picked, setPicked] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [wrong, setWrong] = useState("");
  const change: Change = useCallback(
    async (work) => onMarket(await work()),
    [onMarket],
  );
  const chosen =
    market.rivals.find((rival) => rival.id === picked)?.id ?? firstOf(market);
  const front = market.rivals.find((rival) => rival.id === chosen);
  const { asks, can_edit: can } = market;

  useEffect(() => {
    if (!said || view !== "say") return;
    const card = document.getElementById(`say-${said}`);
    card?.scrollIntoView?.({ block: "center", behavior: "smooth" });
  }, [said, view]);

  if (!asks)
    return (
      <div className={styles.page} data-first="">
        <div className={styles.table}>
          <MarketBoard market={market} chosen={null} onChoose={() => {}} />
        </div>
        <section className={styles.ask}>
          <h1>Who else sells this near you?</h1>
          {can ? (
            <AsksForm
              first
              asks={null}
              suggested={market.suggested_sells}
              onSave={(next) => change(() => saveAsks(next))}
            />
          ) : (
            <p>The owner says first what you sell and where.</p>
          )}
        </section>
      </div>
    );

  const again = async (kind: "rivals" | "news") => {
    setWrong("");
    try {
      await change(() => lookAgain(kind));
    } catch (error) {
      setWrong(error instanceof Error ? error.message : "Try again.");
    }
  };
  const looked = (kind: "rivals" | "news", on: string | null) => (
    <p className={styles.looked}>
      {market.waiting === kind
        ? on
          ? `From ${dayWords(on)}. A new look is waiting.`
          : "Waiting to be looked up."
        : on
          ? `Looked up ${dayWords(on)}`
          : "Not looked up yet."}
      {can && on && market.waiting !== kind && market.again_left > 0 ? (
        <button
          type="button"
          data-sx-feature="market_look_again"
          onClick={() => void again(kind)}
        >
          <RotateCw size={14} strokeWidth={2.4} aria-hidden="true" />
          Look again
        </button>
      ) : null}
    </p>
  );
  const where = [asks.area, asks.city].filter(Boolean).join(", ");
  return (
    <div className={styles.page} data-view={view}>
      <div className={styles.head}>
        {can ? (
          <button
            type="button"
            className={styles.where}
            data-sx-feature="market_asks_open"
            aria-label={`${asks.sells} near ${where}. Change`}
            onClick={() => setAsking(true)}
          >
            <span>
              {asks.sells} near {where}
            </span>
            <Pencil size={14} strokeWidth={2.2} aria-hidden="true" />
          </button>
        ) : (
          <p className={styles.where}>
            <span>
              {asks.sells} near {where}
            </span>
          </p>
        )}
        <div className={styles.tabs}>
          <Segmented
            label="Your market"
            items={VIEWS}
            value={view}
            onChange={setView}
            data-sx-feature="market_view"
            telemetryValues={{ near: "board", week: "week", say: "advise" }}
          />
        </div>
      </div>
      {wrong ? (
        <p className={styles.wrong} role="alert">
          {wrong}
        </p>
      ) : null}

      <section className={styles.near} data-part="near" aria-label="Nearby">
        <div className={styles.table}>
          <MarketBoard
            market={market}
            chosen={chosen}
            onChoose={setPicked}
            waiting={!market.rivals.length}
          />
        </div>
        <div className={styles.beside}>
          {front ? (
            <>
              <InFront
                rival={front}
                market={market}
                change={change}
                onSay={(id) => {
                  setSaid(id);
                  setView("say");
                }}
              />
              <Ladder market={market} chosen={chosen} onChoose={setPicked} />
            </>
          ) : (
            <div className={styles.none}>
              <h2>Nobody stands here yet</h2>
              <p>
                {!market.rivals_on || market.waiting === "rivals"
                  ? "Others who sell the same come here with their price and where we read it."
                  : "We found no company with a page we can show you."}
              </p>
            </div>
          )}
          {market.rivals.some((rival) => rival.spot) ? (
            <Link
              className={styles.toMap}
              href={`${MAP_HREF}${RIVALS}`}
              prefetch={false}
              data-sx-feature="market_map_open"
            >
              <MapPinned size={20} strokeWidth={2.2} aria-hidden="true" />
              See them on the map
            </Link>
          ) : null}
          {can ? <AddRival market={market} change={change} /> : null}
          {looked("rivals", market.rivals_on)}
          {market.map_credit ? (
            <p className={styles.looked}>
              <a
                className={styles.credit}
                href="https://www.openstreetmap.org/copyright"
                target="_blank"
                rel="noopener noreferrer"
                data-sx-feature="market_map_credit"
              >
                Distances from © {market.map_credit}
              </a>
            </p>
          ) : null}
        </div>
      </section>

      <section data-part="week" aria-label="This week">
        <h2 className={styles.partName}>This week in your trade</h2>
        {market.news.length ? (
          <ThisWeek news={market.news} />
        ) : (
          <div className={styles.none}>
            <h2>
              {market.news_on
                ? "Nothing for you this week"
                : "Not looked up yet"}
            </h2>
            <p>News comes here only with the page it is from and its day.</p>
          </div>
        )}
        {market.news_on ? looked("news", market.news_on) : null}
      </section>

      <section data-part="say" aria-label="What to say">
        <h2 className={styles.partName}>What to say</h2>
        {market.says.length ? (
          <ul className={styles.says}>
            {market.says.map((card) => (
              <SayCard
                key={card.id}
                card={card}
                can={can}
                change={change}
                open={card.id === said}
              />
            ))}
          </ul>
        ) : (
          <div className={styles.none}>
            <h2>No answer written yet</h2>
            <p>
              What your seller says when a customer names another company. You
              read it before your team does.
            </p>
          </div>
        )}
        {can ? <WriteCard market={market} change={change} /> : null}
      </section>

      <Sheet
        open={asking}
        onClose={() => setAsking(false)}
        title="What we look for"
      >
        <AsksForm
          key={String(asking)}
          first={false}
          asks={asks}
          suggested={market.suggested_sells}
          onSave={async (next) => {
            await change(() => saveAsks(next));
            setAsking(false);
          }}
        />
      </Sheet>
    </div>
  );
}

function Mine({ who }: { who: string | null }) {
  const [market, setMarket] = useState<Market | null>(null);
  const [failed, setFailed] = useState("");
  const [tries, setTries] = useState(0);
  const live = useRef(true);
  const take = useCallback(
    (next: Market) => {
      if (!live.current) return;
      heardMarket(who, next, true);
      setMarket(next);
    },
    [who],
  );
  useEffect(() => {
    live.current = true;
    readMarket()
      .then(take)
      .catch((error: unknown) => {
        if (live.current)
          setFailed(
            error instanceof MarketError
              ? error.message
              : "Couldn’t reach Sales XRay just now.",
          );
      });
    return () => {
      live.current = false;
    };
  }, [take, tries]);
  if (failed && !market)
    return (
      <DidntLoad
        what="Your market"
        onRetry={() => {
          setFailed("");
          setTries((count) => count + 1);
        }}
      />
    );
  if (!market) return <Outline />;
  if (!market.enabled)
    return (
      <div className={styles.none}>
        <h2>Not on for your company</h2>
        <p>Your owner can ask us for it.</p>
      </div>
    );
  return <MarketView market={market} onMarket={take} />;
}

export function MarketRoute() {
  const access = useWorkspaceAccess();
  if (access?.authenticated === true && access.status === "ready")
    return (
      <Frame authenticated>
        <Mine
          key={brainWho(access.context) ?? "none"}
          who={brainWho(access.context)}
        />
      </Frame>
    );
  const loading =
    !access || access.authenticated === null || access.status === "loading";
  return loading ? (
    <MarketSkeleton />
  ) : (
    <Frame authenticated={access.authenticated === true}>
      <SignedOutWelcome
        title="Sign in to see your market"
        text="Who else sells this near you, and what to say when they are named."
      />
    </Frame>
  );
}
