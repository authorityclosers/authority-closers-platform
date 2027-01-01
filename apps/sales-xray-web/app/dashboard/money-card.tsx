"use client";

/**
 * Money in your leads: the owner's two figures side by side on the team's Home,
 * on a phone and in the New layout on a computer. Slipping away: leads that did
 * not connect and follow-ups that are late. Can still come: the interested ones
 * and the follow-ups still on time. Each lead counts once, so a late one is
 * slipping and no longer coming. The money is an estimate, 5 wins in 100 at
 * what one sale of the workspace is worth; a lead with an amount of its own counts
 * at that. While nobody knows what a sale is worth the card counts leads, shows no
 * rupees, and asks for it.
 *
 * Each figure is a button: its sum opens under it, in place of the four counts
 * (money-sum.tsx). Until one was opened on this device a light passes over the
 * two. The title opens Revenue leakage, which says why and how much from the
 * company's own leads. Every count opens the list it counts, on the lead type
 * Home shows.
 */

import { ChevronDown, ChevronRight } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";

import { useLeakageDoor } from "../leakage/leakage-door";
import { LEAKAGE_HREF } from "../leakage/leaky-pipe";
import { deskRequest, LeadsError, type LeadPage } from "../leads/leads-client";
import { shortCount } from "../performance/short-count";
import { useDesktopUi } from "../shell/calm/desktop-ui";
import { useDesk } from "../ui/desk";
import { tick } from "../ui/haptics";
import { late } from "../ui/late";
import { ReadyParts } from "../ui/ready-parts";
import { retryHome, useHomeRead } from "./home-load";
import { sideParam, type FloorSide } from "./home-side";
import styles from "./money-card.module.css";
import { MoneyCoins } from "./money-coins";
import {
  dealOf,
  DEFAULT_WINS,
  exactly,
  figureOf,
  moneyIn,
  type LeadCounts,
  type Money,
} from "./money-math";
import {
  HALVES,
  listsOf,
  MoneySum,
  noneWord,
  useMoneyOpened,
  type Half,
} from "./money-sum";
import { COUNT_ONLY, LATE_LEADS } from "./overdue";
import {
  readRevenueTargets,
  REVENUE_CHANGED,
  type RevenueTargets,
} from "./revenue-client";
import { leadsHref } from "./seller-home";

const DealSheet = late(() =>
  import("./money-deal-sheet").then((module) => module.DealSheet),
);
/** What a tap on the card opens. */
const DEAL = [DealSheet];

/** The leads by stage as the lists the card opens show them: no test lead. */
export async function readCounts(
  side: FloorSide,
  fresh: boolean,
  signal: AbortSignal,
): Promise<LeadCounts> {
  const read = (more: string) =>
    deskRequest<LeadPage>(
      `/leads?scope=team${sideParam(side)}${more}${fresh ? "&fresh=1" : ""}&offset=${COUNT_ONLY}`,
      { signal },
    ).then((page) => ({
      counts: page.stage_counts ?? {},
      own: page.stage_worth ?? {},
    }));
  // A server from before doesn't know an option.
  const older = (reason: unknown) => {
    if (!(reason instanceof LeadsError && reason.status === 422)) throw reason;
  };
  try {
    const [all, late] = await Promise.all([
      read("&test=none&worth=1"),
      read(`${LATE_LEADS}&worth=1`),
    ]);
    return {
      all: all.counts,
      late: late.counts,
      noTest: true,
      own: { all: all.own, late: late.own },
    };
  } catch (reason) {
    older(reason);
  }
  const every = read("&test=none").then(
    ({ counts }) => ({ all: counts, noTest: true }),
    async (reason: unknown) => {
      older(reason);
      return { all: (await read("")).counts, noTest: false };
    },
  );
  const [all, late] = await Promise.all([every, read(LATE_LEADS)]);
  return { ...all, late: late.counts };
}

/** Both figures at one size: the longer amount decides. Words in place of an
 *  amount ("All late") are never the large size. */
export function moneySize(figures: string[]): "mid" | "long" | undefined {
  const longest = Math.max(
    0,
    ...figures.map((figure) =>
      figure.startsWith("₹") ? figure.length : figure ? 7 : 0,
    ),
  );
  if (longest > 7) return "long";
  return longest > 6 ? "mid" : undefined;
}

/** One glass in two panes that part along a curve down the middle, drawn in the
 *  box's own measure so it fits any width. */
const PANES: Record<Half, string> = {
  slipping: "M0 0H.535C.535 .46 .447 .54 .447 1H0Z",
  coming: "M.553 0H1V1H.465C.465 .54 .553 .46 .553 0Z",
};

function Card({
  money,
  side,
  report = false,
  dealFrom,
  onDeal,
}: {
  /** Null while it is counted: the same card, its figures still to come. */
  money: Money | null;
  side: FloorSide;
  /** Revenue leakage is there for this person: the title opens it. */
  report?: boolean;
  /** Where the worth of one win comes from, in a few words. */
  dealFrom?: string;
  /** Opens the way to change the estimate, for people who may. */
  onDeal?: () => void;
}) {
  const id = useId().replace(/\W/g, "");
  const box = useRef<HTMLElement>(null);
  const [open, setOpen] = useState<Half | null>(null);
  // What is folding away keeps its words until it is gone.
  const [last, setLast] = useState<Half>("slipping");
  const [known, setKnown] = useMoneyOpened();
  // The fall is a phone's: on a computer's Home the coins lie there.
  const desk = useDesk();
  const figures = HALVES.map(({ key }) =>
    !money
      ? ""
      : money[key].leads
        ? figureOf(money[key])
        : noneWord(key, money),
  );
  const unknown =
    money !== null && HALVES.some(({ key }) => money[key].worth === null);
  const own = money && (money.slipping.own.leads || money.coming.own.leads);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || document.querySelector("dialog[open]"))
        return;
      setOpen(null);
      box.current
        ?.querySelector<HTMLElement>(`button[data-half="${open}"]`)
        ?.focus({ preventScroll: true });
    };
    // On a computer the sum lies over what is below: a click there closes it.
    const onPress = (event: PointerEvent) => {
      const card = box.current;
      const under = card?.querySelector("[data-money-under]");
      if (
        !under ||
        getComputedStyle(under).position !== "absolute" ||
        !(event.target instanceof Element) ||
        card!.contains(event.target) ||
        event.target.closest("dialog")
      )
        return;
      setOpen(null);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPress);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPress);
    };
  }, [open]);
  const show = (half: Half) => {
    tick();
    setKnown();
    setLast(half);
    setOpen(open === half ? null : half);
  };
  return (
    <section
      ref={box}
      className={styles.card}
      aria-labelledby={`${id}-title`}
      aria-busy={money ? undefined : true}
      data-money=""
      data-open={open ?? undefined}
    >
      <div className={styles.head}>
        <h2 id={`${id}-title`}>
          {report && money ? (
            <Link
              className={styles.why}
              data-sx-feature="home_money_open_leakage"
              title="Revenue leakage"
              href={LEAKAGE_HREF}
            >
              Money in your leads
              <ChevronRight size={18} strokeWidth={2.4} aria-hidden="true" />
            </Link>
          ) : (
            "Money in your leads"
          )}
        </h2>
        {unknown ? (
          onDeal ? (
            <button
              type="button"
              className={styles.say}
              data-sx-feature="home_money_say_deal"
              onClick={onDeal}
            >
              What is one sale worth?
              <ChevronRight size={16} strokeWidth={2.4} aria-hidden="true" />
            </button>
          ) : null
        ) : (
          <p className={styles.rule}>
            Estimate
            {/* A phone says it where the sum opens (money-sum.tsx). */}
            <span className={styles.ruleMore}>
              {" · "}
              {money?.wins ?? DEFAULT_WINS} wins in 100
              {money?.deal
                ? own
                  ? `, usually ${exactly(money.deal)} a win`
                  : `, ${exactly(money.deal)} a win`
                : null}
            </span>
          </p>
        )}
      </div>
      <div
        className={styles.glass}
        data-hint={money && !known ? "" : undefined}
      >
        <svg className={styles.shapes} width="0" height="0" aria-hidden="true">
          {HALVES.map(({ key }) => (
            <clipPath
              key={key}
              id={`${id}-${key}`}
              clipPathUnits="objectBoundingBox"
            >
              <path d={PANES[key]} />
            </clipPath>
          ))}
        </svg>
        {HALVES.map(({ key }) => (
          <span
            key={key}
            className={styles.pane}
            data-half={key}
            style={{ clipPath: `url(#${id}-${key})` }}
            aria-hidden="true"
          />
        ))}
        {money ? (
          <MoneyCoins
            // With no amounts the coins lie as the leads do.
            slipping={unknown ? money.slipping.leads : money.slipping.worth!}
            coming={unknown ? money.coming.leads : money.coming.worth!}
            calm={desk}
          />
        ) : null}
        {HALVES.map(({ key }) => (
          <span
            key={key}
            className={styles.veil}
            data-on={open === key ? "" : undefined}
            style={{ clipPath: `url(#${id}-${key})` }}
            aria-hidden="true"
          />
        ))}
        {HALVES.map(({ key, name }, index) => (
          <button
            key={key}
            type="button"
            className={styles.figureHalf}
            data-half={key}
            data-sx-feature={`home_money_${key}`}
            disabled={!money}
            aria-expanded={open === key}
            aria-controls={`${id}-sum`}
            onClick={() => show(key)}
          >
            <strong data-size={moneySize(figures)}>
              {figures[index] || <i />}
            </strong>
            <span>
              {name}
              <ChevronDown size={16} strokeWidth={2.6} aria-hidden="true" />
            </span>
          </button>
        ))}
      </div>
      <div className={styles.under}>
        <div
          className={`${styles.fold} ${styles.counts}`}
          data-shown={open ? undefined : ""}
        >
          <div inert={open !== null}>
            <ul className={styles.cells}>
              {listsOf(money).map(
                ({ key, half, name, Icon, count, query, feature }) => {
                  const words = (
                    <>
                      <span className={styles.figure}>
                        <Icon size={20} strokeWidth={2} aria-hidden="true" />
                        <b>{count === null ? <i /> : shortCount(count)}</b>
                      </span>
                      <span className={styles.name}>{name}</span>
                    </>
                  );
                  return (
                    <li key={key} data-half={half} data-cell={key}>
                      {count ? (
                        <Link
                          data-sx-feature={feature}
                          href={leadsHref(side, query)}
                        >
                          {words}
                        </Link>
                      ) : (
                        <span>{words}</span>
                      )}
                    </li>
                  );
                },
              )}
            </ul>
          </div>
        </div>
        <div
          id={`${id}-sum`}
          className={`${styles.fold} ${styles.worked}`}
          data-money-under=""
          data-shown={open ? "" : undefined}
          role="region"
          aria-label={`How ${HALVES.find(({ key }) => key === last)!.name} is worked out`}
        >
          <div inert={open === null}>
            {money && (open || known) ? (
              <MoneySum
                key={last}
                half={last}
                money={money}
                side={side}
                report={report}
                dealFrom={dealFrom}
                onChange={onDeal}
              />
            ) : null}
          </div>
        </div>
      </div>
    </section>
  );
}

/** The card's place while Home has read nothing yet. */
export function MoneyOutline() {
  return <Card money={null} side="all" />;
}

/** Owners and managers only: the team's leads are theirs to see. It stays away
 *  while no lead is waiting in any of the four groups, or when the read fails. */
export function MoneyCard({ side }: { side: FloorSide }) {
  // The New layout's lists on a computer leave older leads out: so do these.
  const fresh = useDesktopUi();
  const counts = useHomeRead(
    `money:${side}${fresh ? ":fresh" : ""}`,
    (signal) => readCounts(side, fresh, signal),
  );
  const targets = useHomeRead("revenue:targets", (signal) =>
    readRevenueTargets(undefined, signal),
  );
  // With other prices a lead's own amount is another one: the leads are read again.
  useEffect(() => {
    window.addEventListener(REVENUE_CHANGED, retryHome);
    return () => window.removeEventListener(REVENUE_CHANGED, retryHome);
  }, []);
  const report = useLeakageDoor();
  const [saved, setSaved] = useState<RevenueTargets | null>(null);
  // Null until it is asked for once: the sheet's code waits for that.
  const [changing, setChanging] = useState<boolean | null>(null);
  // What was saved here stands until the next read has it too.
  const known =
    saved && saved.revision >= (targets.value?.revision ?? 0)
      ? saved
      : targets.value;
  if (!counts.value) return counts.failed ? null : <MoneyOutline />;
  if (!known && !targets.failed) return <MoneyOutline />;
  const worth = dealOf(known);
  const money = moneyIn(counts.value, worth.deal, known?.wins_in_100);
  if (!money.slipping.leads && !money.coming.leads) return null;
  return (
    <>
      <Card
        money={money}
        side={side}
        report={report}
        // Not read: whose amount it is isn't known, so it isn't said.
        dealFrom={known ? worth.from : undefined}
        onDeal={known?.can_manage ? () => setChanging(true) : undefined}
      />
      {known?.can_manage ? <ReadyParts parts={DEAL} /> : null}
      {known?.can_manage && changing !== null ? (
        <DealSheet
          open={changing}
          onClose={() => setChanging(false)}
          targets={known}
          counts={counts.value}
          onSaved={setSaved}
        />
      ) : null}
    </>
  );
}
