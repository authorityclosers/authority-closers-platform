"use client";

/**
 * /leads/money/commission: what a seller earned on money that came in, and when
 * they get it. A seller sees their own; the owner sees every seller, sets each
 * one's percent and marks what was paid. Off until the owner switches it on,
 * and not in the iPhone app.
 */

import { Settings2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

import { AcquisitionShell } from "../../../acquisition-shell";
import { displayName } from "../../../display-name";
import { useIPhoneApp } from "../../../in-app-client";
import { SlideText } from "../../../report-library/call-parts";
import { SignedOutWelcome } from "../../../shell/signed-out-welcome";
import { PageHeader, Skeleton } from "../../../ui/kit";
import { Sheet } from "../../../ui/sheet";
import { useWorkspaceAccess } from "../../../workspace-access";
import { Face } from "../face";
import { MoneyError } from "../money-client";
import money from "../money.module.css";
import { dayWords, exact, today } from "../money-words";
import { sayFailed } from "../person-sheet";
import sheet from "../person-sheet.module.css";
import {
  decide,
  readCommission,
  readSeller,
  saySame,
  type CommissionPage,
  type Question,
  type SameAsk,
  type Seller,
  type SellerRow,
} from "./commission-client";
import { Amount, Lines, SumOf } from "./commission-parts";
import { ChoicesForm, SellerSteps, type SellerStep } from "./commission-steps";
import { percent, ruleWords, signed } from "./commission-words";
import styles from "./commission.module.css";
import { NothingEarned, WhatItCost } from "./profit-asks";
import { profitRuleWords, speech } from "./profit-words";

const TITLE = "Commission";
const BACK = { href: "/leads/money", label: "Money to collect" };

export function CommissionSkeleton() {
  return (
    <AcquisitionShell authenticated={false} loading active="leads">
      <PageHeader title={TITLE} titleInBar back={BACK} />
      <Waiting />
    </AcquisitionShell>
  );
}

function Waiting() {
  return (
    <div className={styles.page} aria-busy="true">
      <div className={styles.sum}>
        <Skeleton width="44%" height={20} />
        <div className={`${money.number} ${styles.number}`} data-ghost="">
          <Skeleton width="78%" height={72} />
        </div>
        <Skeleton width="52%" height={20} />
      </div>
      <div className={money.rows} aria-hidden="true">
        {[0, 1, 2, 3].map((row) => (
          <span key={row} className={money.ghostRow}>
            <Skeleton width="46%" height={16} />
            <Skeleton width={72} height={18} />
          </span>
        ))}
      </div>
    </div>
  );
}

type Read =
  | { state: "loading" }
  | { state: "ready"; page: CommissionPage }
  | { state: "failed"; words: string };

export function CommissionView() {
  const router = useRouter();
  const iPhoneApp = useIPhoneApp();
  const [read, setRead] = useState<Read>({ state: "loading" });
  const [opened, setOpened] = useState<{
    row: SellerRow;
    step: SellerStep;
  } | null>(null);
  const [settling, setSettling] = useState(false);
  const turn = useRef(0);
  const load = useCallback(async (signal?: AbortSignal) => {
    const mine = ++turn.current;
    try {
      const page = await readCommission(signal);
      if (mine === turn.current) setRead({ state: "ready", page });
    } catch (error) {
      if (signal?.aborted || mine !== turn.current) return;
      const words =
        error instanceof MoneyError ? error.message : "It didn’t load.";
      setRead((now) =>
        now.state === "ready" ? now : { state: "failed", words },
      );
    }
  }, []);
  useEffect(() => {
    if (iPhoneApp) {
      router.replace(BACK.href);
      return;
    }
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the read's answer
    void load(controller.signal);
    return () => controller.abort();
  }, [load, iPhoneApp, router]);

  const page = read.state === "ready" && !iPhoneApp ? read.page : null;
  const put = (next: CommissionPage) => {
    turn.current += 1;
    setRead({ state: "ready", page: next });
  };
  return (
    <>
      <PageHeader title={TITLE} titleInBar back={BACK} />
      {read.state === "failed" ? (
        <div className={money.failed}>
          <p>{read.words}</p>
          <button
            type="button"
            className={money.pill}
            data-sx-feature="commission_retry"
            onClick={() => {
              setRead({ state: "loading" });
              void load();
            }}
          >
            Try again
          </button>
        </div>
      ) : !page ? (
        <Waiting />
      ) : !page.on ? (
        page.can_set ? (
          <div className={styles.setup}>
            <h2>Pay sellers a part of the money that comes in</h2>
            <ChoicesForm
              choices={page.choices}
              label="Switch on"
              turnsOn
              onSaved={put}
            />
          </div>
        ) : (
          <div className={money.failed}>
            <p>Your company hasn’t set up commission.</p>
          </div>
        )
      ) : (
        <div className={styles.page}>
          {page.can_set ? (
            <Everyone
              page={page}
              onOpen={(row) =>
                setOpened({ row, step: row.rule ? "seller" : "rule" })
              }
              onDecided={put}
              onSettings={() => setSettling(true)}
            />
          ) : page.mine ? (
            <Mine seller={page.mine} />
          ) : (
            <div className={money.failed}>
              <p>You have no commission here.</p>
            </div>
          )}
        </div>
      )}
      {page?.can_set ? (
        <>
          <SellerSheet
            opened={opened}
            onStep={(step) =>
              setOpened((now) => (now ? { ...now, step } : now))
            }
            onClose={() => setOpened(null)}
            onChanged={() => void load()}
          />
          <Sheet
            open={settling}
            onClose={() => setSettling(false)}
            title="How it is counted"
            data-sx-feature="commission_choices"
          >
            <ChoicesForm
              key={String(settling)}
              choices={page.choices}
              label="Save"
              profit={page.profit}
              onSaved={(next) => {
                put(next);
                setSettling(false);
              }}
            />
          </Sheet>
        </>
      ) : null}
    </>
  );
}

function Mine({ seller }: { seller: Seller }) {
  return (
    <>
      <div className={styles.side}>
        <SumOf seller={seller} own hero />
        {seller.rule ? (
          <p className={sheet.note}>
            {seller.rule.of === "profit"
              ? profitRuleWords(seller.rule)
              : ruleWords(seller.rule)}
          </p>
        ) : null}
      </div>
      <div className={`${sheet.view} ${styles.lists}`}>
        <Lines seller={seller} own />
        {seller.payouts.some((one) => !one.undone) ? (
          <section className={styles.paid} aria-label="Paid to you">
            <h2>Paid to you</h2>
            <ul className={sheet.list}>
              {seller.payouts
                .filter((one) => !one.undone)
                .map((one) => (
                  <li key={one.payout_id}>
                    <div className={sheet.row}>
                      <span>
                        <strong>{dayWords(one.day)}</strong>
                        {one.reference ? <small>{one.reference}</small> : null}
                      </span>
                      <b data-tone="came">{signed(one.amount)}</b>
                    </div>
                  </li>
                ))}
            </ul>
          </section>
        ) : null}
      </div>
    </>
  );
}

function Everyone({
  page,
  onOpen,
  onDecided,
  onSettings,
}: {
  page: CommissionPage;
  onOpen: (row: SellerRow) => void;
  onDecided: (next: CommissionPage) => void;
  onSettings: () => void;
}) {
  const open = exact(
    page.sellers.reduce((sum, row) => sum + Math.max(0, row.to_pay), 0),
  );
  const days = page.sellers.flatMap((row) =>
    row.to_pay > 0 && row.next_pay_day ? [row.next_pay_day] : [],
  );
  const next = days.sort()[0];
  return (
    <>
      <div className={styles.side}>
        <section className={styles.sum} aria-label="To pay">
          <div className={styles.head}>
            <h2>To pay</h2>
            <button
              type="button"
              className={money.round}
              aria-label="How commission is counted"
              data-sx-feature="commission_settings"
              onClick={onSettings}
            >
              <Settings2 size={20} aria-hidden="true" />
            </button>
          </div>
          <Amount amount={open} hero />
          {next ? (
            <p>
              {next === today() ? "next is today" : `next on ${dayWords(next)}`}
            </p>
          ) : null}
        </section>
        {page.questions.map((question) => (
          <Ask
            key={`${question.lead_id}:${question.due_id}`}
            question={question}
            onDecided={onDecided}
          />
        ))}
        {page.costs?.map((ask) => (
          <WhatItCost
            key={`${ask.lead_id}:${ask.due_id}`}
            ask={ask}
            onSaid={onDecided}
          />
        ))}
        {page.no_profit?.map((order) => (
          <NothingEarned
            key={`${order.lead_id}:${order.due_id}`}
            order={order}
            onRead={onDecided}
          />
        ))}
        {page.same.map((ask) => (
          <OneOrTwo
            key={`${ask.lead_id}:${ask.pay_id}`}
            ask={ask}
            onSaid={onDecided}
          />
        ))}
      </div>
      <div className={`${sheet.view} ${styles.lists}`}>
        <ul className={money.rows} aria-label="Sellers">
          {page.sellers.map((row) => (
            <li key={row.person_id}>
              <button
                type="button"
                data-sx-feature="commission_seller_open"
                onClick={() => onOpen(row)}
              >
                <span className={money.name}>
                  <strong className={styles.seller}>
                    <Face id={row.person_id} name={row.name} />
                    <SlideText>{displayName(row.name)}</SlideText>
                  </strong>
                  <small>
                    {row.rule ? (
                      <>
                        <span>
                          {row.rule.of === "profit"
                            ? speech().row(
                                percent(row.rule.first_percent),
                                percent(row.rule.repeat_percent),
                              )
                            : `${percent(row.rule.first_percent)} first, ${percent(row.rule.repeat_percent)} repeat`}
                        </span>
                        {row.waiting ? (
                          <span>{signed(row.waiting)} more to come</span>
                        ) : null}
                      </>
                    ) : (
                      <span data-tone="late">Set their percent</span>
                    )}
                  </small>
                </span>
                <b>{signed(row.to_pay)}</b>
              </button>
            </li>
          ))}
        </ul>
        {page.nobody.length ? (
          <Nobody orders={page.nobody} onDecided={onDecided} />
        ) : null}
      </div>
    </>
  );
}

/** Orders nobody earns on, by the owner's own word: it can be changed. */
function Nobody({
  orders,
  onDecided,
}: {
  orders: Question[];
  onDecided: (next: CommissionPage) => void;
}) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <section className={styles.paid} aria-label="Nobody earns on">
      <h2>Nobody earns on</h2>
      <ul className={sheet.list}>
        {orders.map((one) => {
          const key = `${one.lead_id}:${one.due_id}`;
          return (
            <li key={key}>
              <button
                type="button"
                className={sheet.row}
                aria-expanded={open === key}
                data-sx-feature="commission_nobody_open"
                onClick={() => setOpen(open === key ? null : key)}
              >
                <span>
                  <strong>{displayName(one.name)}</strong>
                  <small>
                    <span>Change</span>
                  </small>
                </span>
                <b>{signed(one.received)}</b>
              </button>
              {open === key ? (
                <Who question={one} onDecided={onDecided} again />
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Money by a link and a typed payment look like the same one. */
function OneOrTwo({
  ask,
  onSaid,
}: {
  ask: SameAsk;
  onSaid: (next: CommissionPage) => void;
}) {
  const [busy, setBusy] = useState(false);
  const say = async (same: boolean) => {
    setBusy(true);
    try {
      onSaid(await saySame(ask, same));
    } catch (error) {
      sayFailed("Not saved", error);
      setBusy(false);
    }
  };
  return (
    <section className={styles.ask} aria-label="One payment or two?">
      <strong>{displayName(ask.name)}: one payment or two?</strong>
      <p>
        {signed(ask.amount)} came by a payment link on {dayWords(ask.link_day)},
        and {signed(ask.amount)} was written down for {dayWords(ask.typed_day)}.
        One payment earns once.
      </p>
      <div className={sheet.steps}>
        {([true, false] as const).map((same) => (
          <button
            key={String(same)}
            type="button"
            disabled={busy}
            data-sx-feature="commission_same"
            onClick={() => void say(same)}
          >
            {same ? "One" : "Two"}
          </button>
        ))}
      </div>
    </section>
  );
}

/** The customer is with another seller now, or first bought before the seller's percent
 *  began: the owner says who earns. */
function Ask({
  question,
  onDecided,
}: {
  question: Question;
  onDecided: (next: CommissionPage) => void;
}) {
  return (
    <section className={styles.ask} aria-label="Who earns on it?">
      <strong>Who earns on {displayName(question.name)}?</strong>
      <p>
        {signed(question.received)} came in,{" "}
        {question.why === "early"
          ? "and they first bought before the percent began."
          : "and the lead moved to another seller."}
      </p>
      <Who question={question} onDecided={onDecided} />
    </section>
  );
}

/** The people to pick from, and nobody. */
function Who({
  question,
  onDecided,
  again = false,
}: {
  question: Question;
  onDecided: (next: CommissionPage) => void;
  /** Nobody was the answer; it is picked anew. */
  again?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const say = async (person: string | null) => {
    setBusy(true);
    try {
      onDecided(await decide(question, person));
    } catch (error) {
      sayFailed("Not saved", error);
      setBusy(false);
    }
  };
  return (
    <div className={again ? `${sheet.steps} ${styles.turn}` : sheet.steps}>
      {question.people.map((one) => (
        <button
          key={one.person_id}
          type="button"
          disabled={busy}
          data-sx-feature="commission_decide"
          onClick={() => void say(one.person_id)}
        >
          {displayName(one.name)}
        </button>
      ))}
      {again ? null : (
        <button
          type="button"
          disabled={busy}
          data-sx-feature="commission_decide_nobody"
          onClick={() => void say(null)}
        >
          Nobody
        </button>
      )}
    </div>
  );
}

function SellerSheet({
  opened,
  onStep,
  onClose,
  onChanged,
}: {
  opened: { row: SellerRow; step: SellerStep } | null;
  onStep: (step: SellerStep) => void;
  onClose: () => void;
  onChanged: () => void;
}) {
  // The last one stays drawn while the sheet slides away.
  const [last, setLast] = useState(opened);
  if (opened && opened !== last) setLast(opened);
  const person = last?.row.person_id ?? null;
  const isOpen = opened !== null;
  const [seller, setSeller] = useState<Seller | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (!isOpen || !person) return;
    const controller = new AbortController();
    readSeller(person, controller.signal).then(
      (next) => {
        setSeller(next);
        setFailed(null);
      },
      (error) => {
        if (!controller.signal.aborted)
          setFailed(
            error instanceof MoneyError ? error.message : "It didn’t load.",
          );
      },
    );
    return () => controller.abort();
  }, [isOpen, person, round]);
  const shown = seller?.person_id === person ? seller : null;
  const name = last ? displayName(last.row.name) : "";
  return (
    <Sheet
      open={isOpen}
      onClose={onClose}
      title={<SlideText>{name}</SlideText>}
      className={sheet.sheet}
      data-sx-feature="commission_seller"
    >
      {failed && !shown ? (
        <div className={sheet.failed}>
          <p>{failed}</p>
          <button
            type="button"
            className={sheet.quiet}
            data-sx-feature="commission_seller_retry"
            onClick={() => {
              setFailed(null);
              setRound((value) => value + 1);
            }}
          >
            Try again
          </button>
        </div>
      ) : !shown || !last ? (
        <div className={sheet.view} aria-busy="true">
          <Skeleton width="34%" height={20} />
          <Skeleton width="58%" height={48} />
          <Skeleton width="100%" height={60} />
          <Skeleton width="100%" height={60} />
        </div>
      ) : (
        <SellerSteps
          seller={shown}
          step={last.step}
          onStep={onStep}
          onChanged={(next) => {
            setSeller(next);
            onChanged();
          }}
        />
      )}
    </Sheet>
  );
}

export function CommissionRoute() {
  const access = useWorkspaceAccess();
  const authenticated =
    access?.authenticated === true &&
    access.status === "ready" &&
    !!access.context;
  if (!authenticated) {
    const loading =
      !access || access.authenticated === null || access.status === "loading";
    return loading ? (
      <CommissionSkeleton />
    ) : (
      <AcquisitionShell
        authenticated={access?.authenticated === true}
        active="leads"
      >
        <SignedOutWelcome
          title="Sign in to see your commission"
          text="What you earned, and when you get it."
        />
      </AcquisitionShell>
    );
  }
  return (
    <AcquisitionShell authenticated active="leads">
      <CommissionView
        key={`${access.context?.personId}:${access.context?.tenantId}`}
      />
    </AcquisitionShell>
  );
}
