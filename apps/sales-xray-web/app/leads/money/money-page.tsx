"use client";

/**
 * /leads/money: what customers still have to pay (owner's order, 26 Dec 2026).
 * One huge number, the one person to remind now, then everyone else. A tap on
 * a person opens their money; reminding, the QR, a payment and a promised day
 * are all in that one sheet. Sellers see their own customers.
 */

import { FileSpreadsheet, Percent, Phone, Plus, Settings2 } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

import { AcquisitionShell } from "../../acquisition-shell";
import { HeroCall, WhatsAppMark } from "../../dashboard/hero-call";
import { displayName } from "../../display-name";
import { useIPhoneApp } from "../../in-app-client";
import { SlideText } from "../../report-library/call-parts";
import { SignedOutWelcome } from "../../shell/signed-out-welcome";
import { FromBefore } from "../../ui/from-before";
import { PageHeader, Skeleton } from "../../ui/kit";
import { useWorkspaceAccess } from "../../workspace-access";
import { handOverLead } from "../lead-handoff";
import { AddSheet } from "./add-sheet";
import { Face } from "./face";
import { useCommissionDoor } from "./commission/commission-client";
import {
  MoneyError,
  readMoney,
  readMoneySettings,
  type MoneyPageData,
  type MoneySettings,
  type PersonRow,
} from "./money-client";
import { MoneyNumber } from "./money-number";
import styles from "./money.module.css";
import { MoneySettingsSheet } from "./money-settings";
import {
  MoneyLinkSheet,
  PayLinks,
  usePayLinks,
  type LinkFor,
} from "./pay-links";
import { bigRupees, dueWords, payWords, rowRupees, today } from "./money-words";
import { PersonSheet, sayFailed, type PersonView } from "./person-sheet";
import { SameQuestion } from "./same-question";
import { QrScreen } from "./qr-screen";

const BACK = { href: "/leads", label: "Leads" };

export function MoneySkeleton() {
  return (
    <AcquisitionShell authenticated={false} loading active="leads">
      <PageHeader title="Money to collect" titleInBar back={BACK} />
      <MoneyWaiting />
    </AcquisitionShell>
  );
}

/** The page's own shape while it is read. */
function MoneyWaiting() {
  return (
    <div className={styles.page} aria-busy="true">
      <div className={styles.top}>
        <div className={styles.number} data-ghost="">
          <Skeleton width="78%" height={92} />
        </div>
        <div className={styles.halves} aria-hidden="true">
          <Skeleton width={120} height={18} />
          <Skeleton width={90} height={18} />
        </div>
        <div className={styles.first} data-ghost="" aria-hidden="true">
          <Skeleton width="56%" height={30} />
          <Skeleton width="34%" height={18} />
          <Skeleton width="100%" height={60} />
        </div>
      </div>
      <div className={styles.rows} aria-hidden="true">
        {[0, 1, 2, 3].map((row) => (
          <span key={row} className={styles.ghostRow}>
            <Skeleton width="46%" height={16} />
            <Skeleton width="62%" height={18} />
          </span>
        ))}
      </div>
    </div>
  );
}

const remindedToday = (row: PersonRow) =>
  row.reminded_at !== null &&
  today(new Date(row.reminded_at).getTime()) === today();

/** Who to remind now: the first one whose day is here or past, who promised
 *  nothing that is still ahead and wasn't reminded today. */
export const firstToRemind = (rows: readonly PersonRow[]): PersonRow | null =>
  rows.find(
    (row) =>
      row.can_change &&
      // How much is left is asked first.
      !row.same?.length &&
      !remindedToday(row) &&
      dueWords(row).tone !== "promised" &&
      (row.days_late > 0 || row.due === today()),
  ) ?? null;

type Read =
  | { state: "loading" }
  /** `old`: a later read failed, so it stands as it was at `at`. */
  | { state: "ready"; page: MoneyPageData; at: number; old?: "still" | "again" }
  | { state: "failed"; words: string };

export type Opened = {
  lead: string;
  view: PersonView;
  /** Opened from the person in the same sheet: Back returns there. */
  stepped?: boolean;
  /** What the QR asked for, when that came in. */
  amount?: number;
};

export function MoneyView({
  initialLead,
  me,
}: {
  initialLead: string | null;
  me: string | null;
}) {
  const router = useRouter();
  const iPhoneApp = useIPhoneApp();
  const [read, setRead] = useState<Read>({ state: "loading" });
  const [setup, setSetup] = useState<MoneySettings | null>(null);
  const [opened, setOpened] = useState<Opened | null>(
    initialLead ? { lead: initialLead, view: "person" } : null,
  );
  const [qr, setQr] = useState<{ row: PersonRow; amount: number } | null>(null);
  const [link, setLink] = useState<
    (LinkFor & { open: boolean; round: number }) | null
  >(null);
  const { links, again: againLinks } = usePayLinks(!iPhoneApp);
  const openLink = (one: LinkFor) =>
    setLink((was) => ({ ...one, open: true, round: (was?.round ?? 0) + 1 }));
  const [adding, setAdding] = useState(false);
  const [settling, setSettling] = useState(false);
  const turn = useRef(0);
  // Commission is not in the iPhone app, as payments aren't.
  const commission = useCommissionDoor(iPhoneApp);

  const load = useCallback(async (signal?: AbortSignal) => {
    const mine = ++turn.current;
    try {
      const page = await readMoney(signal);
      if (mine === turn.current)
        setRead({ state: "ready", page, at: Date.now() });
    } catch (error) {
      if (signal?.aborted || mine !== turn.current) return;
      const words =
        error instanceof MoneyError ? error.message : "It didn’t load.";
      // What is on screen stays, and says from when it is.
      setRead((now) =>
        now.state === "ready"
          ? { ...now, old: "still" }
          : { state: "failed", words },
      );
    }
  }, []);
  const loadSetup = useCallback(
    (signal?: AbortSignal) =>
      readMoneySettings(signal).then(
        (next) => {
          setSetup(next);
          return true;
        },
        (error: unknown) => {
          if (!signal) sayFailed("It didn’t load", error);
          return false;
        },
      ),
    [],
  );
  useEffect(() => {
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the read's answer
    void load(controller.signal);
    void loadSetup(controller.signal);
    const back = () => {
      if (!document.hidden) void load();
    };
    document.addEventListener("visibilitychange", back);
    return () => {
      controller.abort();
      document.removeEventListener("visibilitychange", back);
    };
  }, [load, loadSetup]);

  const callThem = (lead: string) => {
    // The call goes through the lead, so it is logged and recorded as ever.
    handOverLead(lead, true, null, true);
    router.push("/leads");
  };
  const page = read.state === "ready" ? read.page : null;
  const first = page ? firstToRemind(page.rows) : null;
  // Each person once: a question about their payments stands above the list.
  const asked = new Set(page?.asks?.map((row) => row.lead_id));
  const rest = page
    ? page.rows.filter(
        (row) => row.lead_id !== first?.lead_id && !asked.has(row.lead_id),
      )
    : [];
  const faces =
    page !== null &&
    page.can_manage &&
    new Set(page.rows.map((row) => row.owner_person_id)).size > 1;

  return (
    <>
      <PageHeader
        title="Money to collect"
        titleInBar
        back={BACK}
        actions={
          page && (page.can_add || page.can_manage || commission?.on) ? (
            <span className={styles.tools}>
              {commission?.on ? (
                <Link
                  className={styles.round}
                  href="/leads/money/commission"
                  aria-label="Commission"
                  data-sx-feature="money_page_commission"
                >
                  <Percent size={20} aria-hidden="true" />
                </Link>
              ) : null}
              {page.can_manage || setup?.can_set_upi ? (
                <button
                  type="button"
                  className={styles.round}
                  aria-label="Reminders and UPI"
                  data-sx-feature="money_page_settings"
                  onClick={() => {
                    if (setup) setSettling(true);
                    else void loadSetup().then(setSettling);
                  }}
                >
                  <Settings2 size={20} aria-hidden="true" />
                </button>
              ) : null}
              {page.can_add && (page.rows.length || page.came.length) ? (
                <button
                  type="button"
                  className={styles.pill}
                  data-sx-feature="money_page_add"
                  onClick={() => setAdding(true)}
                >
                  <Plus size={18} strokeWidth={2.4} aria-hidden="true" />
                  Add
                </button>
              ) : null}
            </span>
          ) : null
        }
      />
      {read.state === "ready" && read.old ? (
        <FromBefore
          at={read.at}
          busy={read.old === "again"}
          onRetry={() => {
            setRead({ ...read, old: "again" });
            void load();
          }}
        />
      ) : null}
      {read.state === "loading" ? (
        <MoneyWaiting />
      ) : read.state === "failed" ? (
        <div className={styles.failed}>
          <p>{read.words}</p>
          <button
            type="button"
            className={styles.pill}
            data-sx-feature="money_page_retry"
            onClick={() => {
              setRead({ state: "loading" });
              void load();
            }}
          >
            Try again
          </button>
        </div>
      ) : !read.page.rows.length &&
        !read.page.came.length &&
        !read.page.asks?.length ? (
        <>
          <Nobody
            canAdd={read.page.can_add}
            canManage={read.page.can_manage}
            onAdd={() => setAdding(true)}
          />
          <PayLinks links={links} onOpen={openLink} />
        </>
      ) : (
        <div
          className={styles.page}
          data-alone={!rest.length && !read.page.asks?.length ? "" : undefined}
        >
          <div className={styles.top}>
            <Sum page={read.page} />
            {first ? (
              <section
                key={first.lead_id}
                className={styles.first}
                aria-label="Remind first"
              >
                <button
                  type="button"
                  className={styles.who}
                  data-sx-feature="money_first_open"
                  onClick={() =>
                    setOpened({ lead: first.lead_id, view: "person" })
                  }
                >
                  <strong>
                    <SlideText>{displayName(first.name)}</SlideText>
                  </strong>
                  <span className={styles.line}>
                    <span data-tone={dueWords(first).tone}>
                      {dueWords(first).text}
                    </span>
                    <b>{rowRupees(first.left)}</b>
                  </span>
                </button>
                <div className={styles.act}>
                  <HeroCall
                    mark={<WhatsAppMark />}
                    data-sx-feature="money_first_remind"
                    onClick={() =>
                      setOpened({ lead: first.lead_id, view: "remind" })
                    }
                  >
                    Remind
                  </HeroCall>
                  {first.phone_last4 ? (
                    <button
                      type="button"
                      className={styles.disc}
                      aria-label={`Call ${displayName(first.name)}`}
                      data-sx-feature="money_first_call"
                      onClick={() => callThem(first.lead_id)}
                    >
                      <Phone size={22} fill="currentColor" strokeWidth={0} />
                    </button>
                  ) : null}
                </div>
              </section>
            ) : null}
          </div>
          <div className={styles.lists}>
            {read.page.asks?.length ? (
              <ul className={styles.asks} aria-label="One payment, or two?">
                {read.page.asks.map((row) =>
                  row.same?.map((ask) => (
                    <li key={ask.pay_id}>
                      <button
                        type="button"
                        className={styles.asked}
                        data-sx-feature="money_same_open"
                        onClick={() =>
                          setOpened({ lead: row.lead_id, view: "person" })
                        }
                      >
                        <strong>
                          <SlideText>{displayName(row.name)}</SlideText>
                        </strong>
                        <b>
                          {row.left
                            ? `${rowRupees(row.left)} left`
                            : "Nothing left"}
                        </b>
                      </button>
                      {row.can_change ? (
                        <SameQuestion
                          lead={row.lead_id}
                          ask={ask}
                          onDone={() => void load()}
                        />
                      ) : null}
                    </li>
                  )),
                )}
              </ul>
            ) : null}
            {rest.length ? (
              <ul className={styles.rows} aria-label="Who still has to pay">
                {rest.map((row) => {
                  const due = dueWords(row);
                  return (
                    <li key={row.lead_id}>
                      <button
                        type="button"
                        data-sx-feature="money_row_open"
                        onClick={() =>
                          setOpened({ lead: row.lead_id, view: "person" })
                        }
                      >
                        <span className={styles.name}>
                          <strong>
                            <SlideText>{displayName(row.name)}</SlideText>
                          </strong>
                          <small>
                            {faces && row.owner_person_id && row.owner_name ? (
                              <Face
                                id={row.owner_person_id}
                                name={row.owner_name}
                              />
                            ) : null}
                            <span data-tone={due.tone}>{due.text}</span>
                            {remindedToday(row) ? (
                              <span className={styles.sent}>
                                <WhatsAppMark />
                                reminded
                              </span>
                            ) : null}
                          </small>
                        </span>
                        <b>{rowRupees(row.left)}</b>
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : null}
            {read.page.more ? (
              <p className={styles.more}>And {read.page.more} more people.</p>
            ) : null}
          </div>
          <div className={styles.after}>
            {read.page.came.length ? (
              <section className={styles.came} aria-label="Came in">
                <h2>Came in</h2>
                <ul className={styles.rows}>
                  {read.page.came.map((pay) => (
                    <li key={`${pay.lead_id}:${pay.pay_id}`}>
                      <button
                        type="button"
                        data-sx-feature="money_came_open"
                        onClick={() =>
                          setOpened({ lead: pay.lead_id, view: "person" })
                        }
                      >
                        <span className={styles.name}>
                          <strong>
                            <SlideText>{displayName(pay.name)}</SlideText>
                          </strong>
                          <small>
                            <span>
                              {payWords({
                                ...pay,
                                by: pay.by ? displayName(pay.by) : null,
                              })}
                            </span>
                          </small>
                        </span>
                        <b data-tone="came">{rowRupees(pay.amount)}</b>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
            <PayLinks links={links} onOpen={openLink} />
          </div>
        </div>
      )}
      <PersonSheet
        opened={opened}
        setup={setup}
        onView={(view) =>
          setOpened((now) =>
            now ? { lead: now.lead, view, stepped: view !== "person" } : now,
          )
        }
        onClose={() => setOpened(null)}
        onChanged={() => void load()}
        onCall={callThem}
        onQr={
          iPhoneApp
            ? null
            : (row, amount) => {
                setOpened(null);
                setQr({ row, amount });
              }
        }
        onLink={
          iPhoneApp || !setup?.pay_link
            ? null
            : ({ person, dues }) => {
                setOpened(null);
                const what = dues.find((due) => due.left > 0);
                openLink({
                  lead: person.lead_id,
                  who: displayName(person.name) || "A lead",
                  ask: {
                    // A link is in whole rupees; what is over closes the due.
                    amount: Math.ceil(person.left),
                    words: what?.what ?? (what?.ref ? `Bill ${what.ref}` : ""),
                  },
                });
              }
        }
        onLead={(lead) => {
          handOverLead(lead, false, null, true);
          router.push("/leads");
        }}
      />
      {qr ? (
        <QrScreen
          row={qr.row}
          amount={qr.amount}
          setup={setup}
          onSetup={setSetup}
          onRetry={() => void loadSetup()}
          onClose={() => setQr(null)}
          onSend={() => {
            setQr(null);
            setOpened({ lead: qr.row.lead_id, view: "remind" });
          }}
          onPaid={(amount) => {
            setQr(null);
            setOpened({ lead: qr.row.lead_id, view: "paid", amount });
          }}
        />
      ) : null}
      {link ? (
        <MoneyLinkSheet
          key={link.round}
          of={link}
          open={link.open}
          onClose={() => setLink({ ...link, open: false })}
          onChanged={() => {
            againLinks();
            void load();
          }}
        />
      ) : null}
      {page?.can_add ? (
        <AddSheet
          open={adding}
          canManage={page.can_manage}
          sold={page.sold}
          me={me}
          onClose={() => setAdding(false)}
          onAdded={() => void load()}
        />
      ) : null}
      {setup && (setup.can_manage || setup.can_set_upi) ? (
        <MoneySettingsSheet
          open={settling}
          setup={setup}
          lastList={page?.last_list ?? null}
          offersCommission={commission?.can_set === true && !commission.on}
          onClose={() => setSettling(false)}
          onSaved={setSetup}
          onChanged={() => void load()}
        />
      ) : null}
    </>
  );
}

/** The number and its two halves; on a computer three figures under it. */
function Sum({ page }: { page: MoneyPageData }) {
  const all = page.total + page.came_in;
  const clear = page.total === 0;
  const shown = clear ? page.came_in : page.total;
  const text = bigRupees(shown);
  return (
    <>
      <h2 className={styles.heard}>
        {clear
          ? `Nothing is left to collect. ${text} came in this month.`
          : `${text} to collect from ${page.people} ${page.people === 1 ? "person" : "people"}. ${bigRupees(page.came_in)} came in this month.`}
      </h2>
      <div className={styles.number}>
        <MoneyNumber
          text={text}
          done={clear ? 1 : all ? page.came_in / all : 0}
        />
      </div>
      <div className={styles.halves} aria-hidden="true">
        {clear ? (
          <>
            <span data-tone="came">came in this month</span>
            <span>nothing to collect</span>
          </>
        ) : (
          <>
            <span data-tone="late">
              to collect from {page.people}
              {page.people === 1 ? " person" : " people"}
            </span>
            {page.came_in ? (
              <span data-tone="came">{bigRupees(page.came_in)} came in</span>
            ) : null}
          </>
        )}
      </div>
      <dl className={styles.figures} aria-hidden="true">
        {page.came_in ? (
          <div>
            <dt data-tone="came">{bigRupees(page.came_in)}</dt>
            <dd>came in this month</dd>
          </div>
        ) : null}
        {page.people ? (
          <div>
            <dt data-tone="late">
              {page.people} {page.people === 1 ? "person" : "people"}
            </dt>
            <dd>still {page.people === 1 ? "has" : "have"} to pay</dd>
          </div>
        ) : null}
        {page.late ? (
          <div>
            <dt>{page.late} late</dt>
            <dd>
              up to {page.most_days} {page.most_days === 1 ? "day" : "days"}
            </dd>
          </div>
        ) : null}
        {page.promised ? (
          <div>
            <dt>{page.promised} promised</dt>
            <dd>a day that is ahead</dd>
          </div>
        ) : null}
      </dl>
    </>
  );
}

/** Nobody owes anything yet: the way in. */
function Nobody({
  canAdd,
  canManage,
  onAdd,
}: {
  canAdd: boolean;
  canManage: boolean;
  onAdd: () => void;
}) {
  return (
    <div className={styles.nobody}>
      <div className={styles.number}>
        <MoneyNumber text="₹" done={1} />
      </div>
      <h2>Who still has to pay you?</h2>
      {canAdd ? (
        <HeroCall
          mark={
            canManage ? (
              <FileSpreadsheet aria-hidden="true" />
            ) : (
              <Plus aria-hidden="true" />
            )
          }
          data-sx-feature="money_empty_add"
          onClick={onAdd}
        >
          {canManage ? "Put in your list" : "Add a customer"}
        </HeroCall>
      ) : null}
    </div>
  );
}

export function MoneyRoute() {
  const access = useWorkspaceAccess();
  const lead = useSearchParams().get("lead");
  const authenticated =
    access?.authenticated === true &&
    access.status === "ready" &&
    !!access.context;
  if (!authenticated) {
    const loading =
      !access || access.authenticated === null || access.status === "loading";
    return loading ? (
      <MoneySkeleton />
    ) : (
      <AcquisitionShell
        authenticated={access?.authenticated === true}
        active="leads"
      >
        <SignedOutWelcome
          title="Sign in to see your money"
          text="Who still has to pay, and a kind reminder in one tap."
        />
      </AcquisitionShell>
    );
  }
  return (
    <AcquisitionShell authenticated active="leads">
      <MoneyView
        key={`${access.context?.personId}:${access.context?.tenantId}`}
        initialLead={
          lead && /^[0-9a-f-]{36}$/i.test(lead) ? lead.toLowerCase() : null
        }
        me={access.context?.personId ?? null}
      />
    </AcquisitionShell>
  );
}
