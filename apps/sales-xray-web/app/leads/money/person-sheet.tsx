"use client";

/**
 * One customer's money in one sheet: what is left, a kind reminder, the QR, a
 * payment, the day they promised, and each amount behind it. The steps change
 * inside the sheet, with a way back; nothing opens on top of it.
 */

import {
  Banknote,
  CalendarCheck,
  ChevronLeft,
  Link2,
  Phone,
  Plus,
  QrCode,
  Undo2,
  UserRound,
} from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { HeroCall, WhatsAppMark } from "../../dashboard/hero-call";
import { displayName } from "../../display-name";
import { notify } from "../../notice-center";
import { SlideText } from "../../report-library/call-parts";
import { useBackClose } from "../../ui/back-close";
import { Segmented, Skeleton } from "../../ui/kit";
import { Sheet } from "../../ui/sheet";
import { DueForm } from "./due-form";
import { Face } from "./face";
import {
  addDue,
  changeDue,
  markPaid,
  MoneyError,
  newCommand,
  promiseDay,
  readPerson,
  takeOff,
  undoPaid,
  type Due,
  type How,
  type MoneySettings,
  type PersonMoney,
  type PersonRow,
} from "./money-client";
import styles from "./person-sheet.module.css";
import {
  dayAfter,
  daysTo,
  dayWords,
  dueWords,
  exact,
  figures,
  payWords,
  rupees,
  today,
  typedAmount,
  whenWords,
} from "./money-words";
import type { Opened } from "./money-page";
import { RemindView } from "./remind-view";
import { SameQuestion } from "./same-question";
import { sayFailed } from "./say-failed";
import { useOnce } from "./use-once";

export type PersonView =
  | "person"
  | "remind"
  | "paid"
  | "promise"
  | "add"
  | `due:${string}`;

export { sayFailed };

const nextTurn = (turns: Record<string, number>, lead: string) =>
  (turns[lead] = (turns[lead] ?? 0) + 1);

const TITLE = {
  remind: "Remind",
  paid: "Money came in",
  promise: "They promised",
  add: "Add an amount",
} as const;

export function PersonSheet({
  opened,
  setup,
  onView,
  onClose,
  onChanged,
  onCall,
  onQr,
  onLink,
  onLead,
}: {
  opened: Opened | null;
  setup: MoneySettings | null;
  onView: (view: PersonView) => void;
  onClose: () => void;
  /** Something of the money changed: the page reads itself again. */
  onChanged: () => void;
  onCall: (lead: string) => void;
  /** Null: no QR here (the iPhone app shows no payments). */
  onQr: ((row: PersonRow, amount: number) => void) | null;
  /** Null: no payment links here (no Razorpay, or the iPhone app). */
  onLink: ((money: PersonMoney) => void) | null;
  onLead: (lead: string) => void;
}) {
  // The last one stays drawn while the sheet slides away.
  const [last, setLast] = useState<Opened | null>(opened);
  if (opened && opened !== last) setLast(opened);
  const lead = last?.lead ?? null;
  const [read, setRead] = useState<{
    lead: string;
    money: PersonMoney | null;
    words?: string;
  } | null>(null);
  const money = read && read.lead === lead ? read.money : null;
  const failed = read && read.lead === lead ? (read.words ?? null) : null;
  // An entry that somebody removed meanwhile can't be changed: the person again.
  const asked = last?.view ?? "person";
  const gone =
    asked.startsWith("due:") &&
    money !== null &&
    !money.dues.some((one) => `due:${one.due_id}` === asked);
  const view = gone ? "person" : asked;
  const isOpen = opened !== null;
  // A slow answer goes on only from the step it was asked in, never from
  // another customer's or a later one.
  const now = useRef(opened);
  useLayoutEffect(() => {
    now.current = opened;
  }, [opened]);
  const still = () => now.current === opened;
  const [round, setRound] = useState(0);
  const again = () => setRound((value) => value + 1);
  // Counted for each customer: an answer asked for before the last read or change is old.
  const turns = useRef<Record<string, number>>({});
  useEffect(() => {
    if (!isOpen || !lead) return;
    const controller = new AbortController();
    const mine = nextTurn(turns.current, lead);
    readPerson(lead, controller.signal).then(
      (next) => {
        if (mine === turns.current[lead]) setRead({ lead, money: next });
      },
      (error) => {
        if (controller.signal.aborted || mine !== turns.current[lead]) return;
        setRead((now) =>
          now?.lead === lead && now.money
            ? now
            : {
                lead,
                money: null,
                words:
                  error instanceof MoneyError
                    ? error.message
                    : "It didn’t load.",
              },
        );
      },
    );
    return () => controller.abort();
  }, [isOpen, lead, round]);

  const put = (next: PersonMoney) => {
    if (lead) nextTurn(turns.current, lead);
    // Kept under the lead it was opened by, also when that one was merged into another; an
    // answer for a sheet that shows someone else by now stays out of it.
    setRead((now) =>
      !lead || (now && now.lead !== lead) ? now : { lead, money: next },
    );
    onChanged();
  };
  const entry = money?.dues.find((one) => `due:${one.due_id}` === view);
  const name = money ? displayName(money.person.name) : "";
  const back = view !== "person";
  // The phone's own Back goes back to the person, where the step was opened there.
  useBackClose(isOpen && back && opened.stepped === true, () =>
    onView("person"),
  );
  const title =
    view === "person"
      ? name || "Money"
      : view.startsWith("due:")
        ? "Change it"
        : TITLE[view as keyof typeof TITLE];
  return (
    <Sheet
      open={isOpen}
      onClose={onClose}
      title={view === "person" && name ? <SlideText>{name}</SlideText> : title}
      lead={
        back ? (
          <button
            type="button"
            className={styles.back}
            aria-label="Back"
            data-sx-feature="money_person_back"
            onClick={() => onView("person")}
          >
            <ChevronLeft size={22} aria-hidden="true" />
          </button>
        ) : undefined
      }
      className={styles.sheet}
      data-sx-feature="money_person"
    >
      {failed ? (
        <div className={styles.failed}>
          <p>{failed}</p>
          <button
            type="button"
            className={styles.quiet}
            data-sx-feature="money_person_retry"
            onClick={() => {
              setRead(null);
              again();
            }}
          >
            Try again
          </button>
        </div>
      ) : !money ? (
        <div className={styles.view} aria-busy="true">
          <Skeleton width="52%" height={40} />
          <Skeleton width="34%" height={18} />
          <Skeleton width="100%" height={60} />
          <Skeleton width="100%" height={76} />
          <Skeleton width="100%" height={56} />
        </div>
      ) : (
        <div
          key={view}
          className={styles.view}
          data-step={back ? "" : undefined}
        >
          {view === "person" ? (
            <Overview
              money={money}
              onView={onView}
              onCall={onCall}
              onQr={onQr}
              onLink={onLink}
              onLead={onLead}
              put={put}
            />
          ) : view === "remind" ? (
            <RemindView
              money={money}
              setup={setup}
              put={put}
              onSent={(next) => {
                put(next);
                if (still()) onClose();
              }}
              onCall={() => onCall(money.person.lead_id)}
            />
          ) : view === "paid" ? (
            <PaidView
              money={money}
              asked={last?.amount}
              onDone={(next) => {
                put(next);
                if (!still()) return;
                if (next.person.left > 0) onView("person");
                else onClose();
              }}
              onStale={again}
              put={put}
            />
          ) : view === "promise" ? (
            <PromiseView
              money={money}
              onStale={again}
              onDone={(next) => {
                put(next);
                if (still()) onView("person");
              }}
            />
          ) : (
            <DueStep
              key={entry ? `${entry.amount} ${entry.due}` : "new"}
              money={money}
              due={entry}
              onStale={again}
              onDone={(next) => {
                put(next);
                if (still()) onView("person");
              }}
              put={put}
            />
          )}
        </div>
      )}
    </Sheet>
  );
}

function Overview({
  money,
  onView,
  onCall,
  onQr,
  onLink,
  onLead,
  put,
}: {
  money: PersonMoney;
  onView: (view: PersonView) => void;
  onCall: (lead: string) => void;
  onQr: ((row: PersonRow, amount: number) => void) | null;
  onLink: ((money: PersonMoney) => void) | null;
  onLead: (lead: string) => void;
  put: (next: PersonMoney) => void;
}) {
  const { person, dues, pays } = money;
  const due = dueWords(person);
  const owes = person.left > 0;
  return (
    <>
      <div className={styles.left}>
        <b data-tone={owes ? undefined : "came"}>
          {owes
            ? rupees(person.left)
            : dues.length
              ? "All paid"
              : "Nothing yet"}
        </b>
        <p>
          {owes ? <span data-tone={due.tone}>{due.text}</span> : null}
          {person.reminded_at && owes ? (
            <span>reminded {whenWords(person.reminded_at)}</span>
          ) : null}
          {person.owner_person_id && person.owner_name ? (
            <span className={styles.seller}>
              <Face id={person.owner_person_id} name={person.owner_name} />
              {displayName(person.owner_name)}
            </span>
          ) : null}
        </p>
      </div>
      {person.can_change
        ? person.same?.map((ask) => (
            <SameQuestion
              key={ask.pay_id}
              lead={person.lead_id}
              ask={ask}
              onDone={put}
            />
          ))
        : null}
      {money.note ? <p className={styles.note}>{money.note}</p> : null}
      {person.can_change && owes ? (
        <>
          <div className={styles.act}>
            <HeroCall
              mark={<WhatsAppMark />}
              data-sx-feature="money_person_remind"
              onClick={() => onView("remind")}
            >
              Remind
            </HeroCall>
            {person.phone_last4 ? (
              <button
                type="button"
                className={styles.disc}
                aria-label="Call"
                data-sx-feature="money_person_call"
                onClick={() => onCall(person.lead_id)}
              >
                <Phone size={22} fill="currentColor" strokeWidth={0} />
              </button>
            ) : null}
          </div>
          <div className={styles.tiles} data-four={onLink ? "" : undefined}>
            {onQr ? (
              <Tile
                icon={<QrCode size={24} />}
                name="money_person_qr"
                onClick={() => onQr(person, person.left)}
              >
                Show QR
              </Tile>
            ) : null}
            {onLink ? (
              <Tile
                icon={<Link2 size={24} />}
                name="money_person_link"
                onClick={() => onLink(money)}
              >
                Payment link
              </Tile>
            ) : null}
            <Tile
              icon={<Banknote size={24} />}
              name="money_person_paid"
              onClick={() => onView("paid")}
            >
              Got paid
            </Tile>
            <Tile
              icon={<CalendarCheck size={24} />}
              name="money_person_promise"
              onClick={() => onView("promise")}
            >
              Promised
            </Tile>
          </div>
        </>
      ) : null}
      {dues.length ? (
        <ul className={styles.list} aria-label="What is due">
          {dues.map((one) => (
            <li key={one.due_id}>
              <DueRow
                due={one}
                onOpen={
                  person.can_change
                    ? () => onView(`due:${one.due_id}`)
                    : undefined
                }
              />
            </li>
          ))}
        </ul>
      ) : null}
      {pays.length ? (
        <ul className={styles.list} aria-label="What came in">
          {pays.map((pay) => (
            <li
              key={`${pay.pay_id}:${pay.undone_at ? "undone" : ""}`}
              data-undone={pay.undone_at ? "" : undefined}
            >
              <span className={styles.row}>
                <span>
                  <strong>
                    {payWords({
                      ...pay,
                      by: pay.by ? displayName(pay.by) : null,
                    })}
                  </strong>
                  {pay.undone_at ? (
                    <small>
                      taken back {whenWords(pay.undone_at)}
                      {pay.undone_by ? ` by ${displayName(pay.undone_by)}` : ""}
                    </small>
                  ) : null}
                </span>
                <b data-tone={pay.undone_at ? undefined : "came"}>
                  {rupees(pay.amount)}
                </b>
                {person.can_change && !pay.undone_at ? (
                  <button
                    type="button"
                    className={styles.small}
                    aria-label={`Take back ${rupees(pay.amount)}`}
                    data-sx-feature="money_person_undo_paid"
                    onClick={() =>
                      undoPaid(person.lead_id, pay.pay_id, newCommand()).then(
                        put,
                        (error) => sayFailed("Not taken back", error),
                      )
                    }
                  >
                    <Undo2 size={18} aria-hidden="true" />
                  </button>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      <div className={styles.foot}>
        {person.can_change ? (
          <button
            type="button"
            className={styles.quiet}
            data-sx-feature="money_person_add"
            onClick={() => onView("add")}
          >
            <Plus size={18} aria-hidden="true" />
            Add amount
          </button>
        ) : null}
        <button
          type="button"
          className={styles.quiet}
          data-sx-feature="money_person_lead"
          onClick={() => onLead(person.lead_id)}
        >
          <UserRound size={18} aria-hidden="true" />
          Open lead
        </button>
      </div>
    </>
  );
}

function Tile({
  icon,
  name,
  onClick,
  children,
}: {
  icon: ReactNode;
  name: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button type="button" data-sx-feature={name} onClick={onClick}>
      <span aria-hidden="true">{icon}</span>
      {children}
    </button>
  );
}

function DueRow({ due, onOpen }: { due: Due; onOpen?: () => void }) {
  const said = dueWords({
    due: due.due,
    days_late: due.days_late,
    promised: null,
  });
  const what = due.what ?? (due.ref ? `Bill ${due.ref}` : null);
  const paid = due.left === 0;
  const body = (
    <>
      <span>
        <strong>{what ?? (due.due ? dayWords(due.due) : "Amount")}</strong>
        <small>
          <span data-tone={paid ? "came" : said.tone}>
            {paid ? "paid" : said.text}
          </span>
          {what && due.ref && due.what ? <span>Bill {due.ref}</span> : null}
          {!paid && due.left < due.amount ? (
            <span>of {rupees(due.amount)}</span>
          ) : null}
        </small>
      </span>
      <b>{rupees(paid ? due.amount : due.left)}</b>
    </>
  );
  return onOpen ? (
    <button
      type="button"
      className={styles.row}
      data-sx-feature="money_person_due"
      onClick={onOpen}
    >
      {body}
    </button>
  ) : (
    <span className={styles.row}>{body}</span>
  );
}

const HOWS: { key: How; label: string }[] = [
  { key: "upi", label: "UPI" },
  { key: "cash", label: "Cash" },
  { key: "bank", label: "Bank" },
  { key: "other", label: "Other" },
];

function PaidView({
  money,
  asked,
  onDone,
  onStale,
  put,
}: {
  money: PersonMoney;
  /** What their QR said; else all of it. */
  asked?: number;
  onDone: (next: PersonMoney) => void;
  onStale: () => void;
  put: (next: PersonMoney) => void;
}) {
  const { person } = money;
  const [text, setText] = useState(() =>
    figures(Math.min(asked ?? person.left, person.left)),
  );
  const [how, setHow] = useState<How>("upi");
  const [busy, setBusy] = useState(false);
  const once = useOnce();
  const amount = typedAmount(text);
  const over = amount !== null && amount > person.left;
  const rest = amount !== null && !over ? exact(person.left - amount) : 0;
  const save = async () => {
    if (amount === null || over || busy) return;
    setBusy(true);
    try {
      const command_id = once.mark(amount, how);
      const next = await markPaid(person.lead_id, {
        command_id,
        amount,
        how,
        seen_left: person.left,
      });
      // Its own, not a teammate's that came in meanwhile.
      const made = next.pays.find(
        (pay) => pay.pay_id === command_id.replaceAll("-", ""),
      );
      notify({
        id: "money-paid",
        tone: "success",
        title: `${rupees(amount)} from ${displayName(person.name)}`,
        message:
          next.person.left > 0
            ? `${rupees(next.person.left)} is left`
            : "All paid",
        timeout: 7000,
        ...(made
          ? {
              action: {
                label: "Undo",
                icon: "none" as const,
                run: () =>
                  void undoPaid(person.lead_id, made.pay_id, newCommand()).then(
                    put,
                    (error) => sayFailed("Not taken back", error),
                  ),
              },
            }
          : {}),
      });
      onDone(next);
    } catch (error) {
      once.failed(error);
      setBusy(false);
      sayFailed("Not marked", error);
      if (error instanceof MoneyError && error.status === 409) onStale();
    }
  };
  return (
    <form
      className={styles.view}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <label className={styles.amount}>
        <span className={styles.heard}>Amount that came in</span>
        <span aria-hidden="true">₹</span>
        <input
          inputMode="decimal"
          autoComplete="off"
          value={text}
          size={Math.max(3, text.length)}
          onFocus={(event) => event.target.select()}
          onChange={(event) => setText(event.target.value)}
        />
      </label>
      <p className={styles.note} data-tone={over ? "late" : undefined}>
        {over
          ? `Only ${rupees(person.left)} is left`
          : amount === null
            ? "Type the amount"
            : rest
              ? `${rupees(rest)} stays to be paid`
              : "Everything is paid with this"}
      </p>
      <div className={styles.across}>
        <Segmented<How>
          label="How it came"
          items={HOWS}
          value={how}
          onChange={setHow}
          data-sx-feature="money_paid_how"
        />
      </div>
      <HeroCall
        type="submit"
        phone={false}
        disabled={amount === null || over || busy}
        data-sx-feature="money_paid_save"
      >
        {amount !== null && !over ? `${rupees(amount)} came in` : "Came in"}
      </HeroCall>
    </form>
  );
}

/** As far ahead as a promise may be (money/book.py). */
const MOST_DAYS = 180;

function PromiseView({
  money,
  onDone,
  onStale,
}: {
  money: PersonMoney;
  onStale: () => void;
  onDone: (next: PersonMoney) => void;
}) {
  const { person } = money;
  const [busy, setBusy] = useState<string | null>(null);
  const save = async (day: string | null) => {
    if (busy !== null) return;
    setBusy(day ?? "off");
    try {
      const next = await promiseDay(person.lead_id, newCommand(), day);
      notify({
        id: "money-promise",
        tone: "success",
        title: day
          ? `${displayName(person.name)} pays on ${dayWords(day)}`
          : "Promise taken off",
        message: day ? "It is a task on that day" : undefined,
        timeout: 5000,
      });
      onDone(next);
    } catch (error) {
      setBusy(null);
      sayFailed("Not saved", error);
      if (error instanceof MoneyError && error.status === 409) onStale();
    }
  };
  const quick = [1, 2, 3, 7].map((count) => dayAfter(count));
  const promised =
    person.promised && daysTo(person.promised) >= 0 ? person.promised : null;
  const [other, setOther] = useState(promised ?? "");
  // The day is saved by its button: a phone's wheel names each day it passes.
  const fits =
    /^20\d\d-\d\d-\d\d$/.test(other) &&
    daysTo(other) >= 0 &&
    daysTo(other) <= MOST_DAYS &&
    other !== promised;
  return (
    <div className={styles.view}>
      <p className={styles.note}>
        {rupees(person.left)}. No reminder goes by itself until that day.
      </p>
      <div className={styles.days}>
        {quick.map((day, index) => (
          <button
            key={day}
            type="button"
            aria-pressed={promised === day}
            disabled={busy !== null}
            data-sx-feature="money_promise_day"
            onClick={() => void save(day)}
          >
            <b>{index === 0 ? "Tomorrow" : `In ${[1, 2, 3, 7][index]} days`}</b>
            <span>{dayWords(day)}</span>
          </button>
        ))}
      </div>
      <label className={styles.field}>
        <span>Another day</span>
        <span className={styles.beside}>
          <input
            type="date"
            min={today()}
            max={dayAfter(MOST_DAYS)}
            value={other}
            disabled={busy !== null}
            onChange={(event) => setOther(event.target.value)}
          />
          <button
            type="button"
            className={styles.quiet}
            disabled={!fits || busy !== null}
            data-sx-feature="money_promise_other"
            onClick={() => void save(other)}
          >
            Save
          </button>
        </span>
      </label>
      {promised ? (
        <button
          type="button"
          className={styles.quiet}
          disabled={busy !== null}
          data-sx-feature="money_promise_off"
          onClick={() => void save(null)}
        >
          Take the promise off
        </button>
      ) : null}
    </div>
  );
}

function DueStep({
  money,
  due,
  onDone,
  onStale,
  put,
}: {
  money: PersonMoney;
  /** None: a new amount. */
  due: Due | undefined;
  /** Someone else changed it: the sheet reads it again. */
  onStale: () => void;
  onDone: (next: PersonMoney) => void;
  put: (next: PersonMoney) => void;
}) {
  const lead = money.person.lead_id;
  const [busy, setBusy] = useState(false);
  const once = useOnce();
  const run = async (work: Promise<PersonMoney>, failed: string) => {
    setBusy(true);
    try {
      onDone(await work);
      return true;
    } catch (error) {
      once.failed(error);
      setBusy(false);
      sayFailed(failed, error);
      if (error instanceof MoneyError && error.status === 409) onStale();
      return false;
    }
  };
  return (
    <DueForm
      start={
        due
          ? { amount: due.amount, due: due.due, what: due.what ?? "" }
          : undefined
      }
      busy={busy}
      save={due ? "Save" : "Add"}
      label={
        due && due.left < due.amount
          ? "The whole amount, with what came in"
          : undefined
      }
      onSave={({ amount, due: day, what }) =>
        void run(
          due
            ? changeDue(lead, due.due_id, {
                command_id: once.mark(due.due_id, amount, day, what),
                amount,
                due: day,
                what: what || null,
                seen_amount: due.amount,
                seen_due: due.due,
              })
            : addDue({
                command_id: once.mark(lead, amount, day, what),
                lead_id: lead,
                amount,
                due: day,
                what: what || null,
              }),
          "Not saved",
        )
      }
    >
      {due && due.left === due.amount ? (
        <button
          type="button"
          className={styles.quiet}
          disabled={busy}
          data-sx-feature="money_due_off"
          onClick={() =>
            void run(
              takeOff(lead, due.due_id, newCommand()),
              "Not removed",
            ).then((went) => {
              if (went)
                notify({
                  id: "money-off",
                  tone: "success",
                  title: `${rupees(due.amount)} removed`,
                  timeout: 7000,
                  action: {
                    label: "Undo",
                    icon: "none",
                    run: () =>
                      void takeOff(lead, due.due_id, newCommand(), true).then(
                        put,
                        (error) => sayFailed("Not put back", error),
                      ),
                  },
                });
            })
          }
        >
          Remove this amount
        </button>
      ) : null}
    </DueForm>
  );
}
