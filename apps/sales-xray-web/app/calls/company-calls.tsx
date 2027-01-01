"use client";

import {
  ArrowRight,
  CheckCheck,
  ChevronRight,
  MessagesSquare,
  PhoneIncoming,
  PhoneMissed,
  PhoneOutgoing,
  FileText,
  Smartphone,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useCompanyArea } from "../company-areas";
import { CALLS_PATH } from "../analysis-routes";
import { companyWords } from "../company-words";
import { inCompanyWorkspace } from "../capture-setup/company-call-log";
import {
  AccountChanged,
  checkAccess,
  type Health,
  readPhones,
  type TeamPhone,
  usePhoneHealth,
  usePhoneIdentity,
} from "../capture-setup/company-health";
import { HistoryLine } from "../capture-setup/company-start";
import { displayName } from "../display-name";
import { CallRecordingAttach } from "../leads/call-recording-attach";
import { handOverAnswer, handOverLead } from "../leads/lead-handoff";
import { answerAccount, useLaterAnswers } from "../leads/pending-answer";
import { Initials } from "../organisation/family";
import { can } from "../organisation/roles";
import { ScreenLink } from "../shell/screen-link";
import { Button } from "../ui/kit";
import { useWorkspaceAccess } from "../workspace-access";
import { CallRowsSkeleton } from "./call-rows-skeleton";
import { useGo } from "./call-rows";
import css from "./company-calls.module.css";

type Call = {
  id: string;
  leadId: string;
  name: string;
  company: string | null;
  stage: string | null;
  seller: string | null;
  at: string;
  direction: string;
  seconds: number;
  outcome: "connected" | "unanswered" | "unknown";
  ask: boolean;
  attach: boolean;
};
type Day = {
  tenantId: string;
  personId: string;
  team: boolean;
  calls: Call[];
  due: number;
};
type Group = {
  ref: string;
  calls: Pick<Call, "at" | "direction" | "seconds">[];
  leads: { id: string; name: string; company: string | null }[];
};
type Account = { tenantId: string; personId: string };
const base = "/v1/lead-desk/";
const clock = new Intl.DateTimeFormat("en-IN", {
  hour: "numeric",
  minute: "2-digit",
  timeZone: "Asia/Kolkata",
});
const date = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  month: "short",
  timeZone: "Asia/Kolkata",
});
/** One of the last seven days: its weekday says which. */
const weekday = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  timeZone: "Asia/Kolkata",
});
const duration = (seconds: number) =>
  seconds < 60
    ? seconds + " sec"
    : Math.floor(seconds / 60) +
      " min" +
      (seconds % 60 ? " " + (seconds % 60) + " sec" : "");
const direction = (value: string) =>
  ({
    incoming: "Incoming",
    outgoing: "Outgoing",
    missed: "Missed call",
    blocked: "Blocked call",
    rejected: "Declined call",
  })[value] ?? "Call";
const sender = ({ tenantId, personId }: Account) => ({
  "X-Lead-Desk-Sender": personId + ":" + tenantId,
});

async function read<T extends { tenantId: string; personId?: string }>(
  path: string,
  account: Account,
  signal: AbortSignal,
  headers: Record<string, string> = {},
) {
  const response = await fetch(path, {
    cache: "no-store",
    credentials: "same-origin",
    redirect: "error",
    signal,
    headers: { ...sender(account), ...headers },
  });
  checkAccess(response);
  const data: T = companyWords(await response.json());
  if (data.tenantId !== account.tenantId || data.personId !== account.personId)
    throw new AccountChanged();
  return data;
}
export function CompanyCalls({ week = false }: { week?: boolean }) {
  const access = useWorkspaceAccess();
  const ctx = access?.context;
  const identity = usePhoneIdentity();
  const limited = !!useCompanyArea();
  const health = usePhoneHealth(limited ? null : identity);
  if (
    !ctx ||
    !access?.authenticated ||
    access.confirmed === false ||
    access.status !== "ready"
  )
    return <CallRowsSkeleton label="Checking your company" />;
  if (
    !inCompanyWorkspace(access) ||
    (!can(ctx.role, "leads.work") && !can(ctx.role, "team.view"))
  )
    return <p>Ask your administrator for access to calls.</p>;
  if (health === undefined)
    return <CallRowsSkeleton label="Checking this phone" />;
  if (
    health?.state === "paused_signed_out" ||
    health?.state === "paused_other_company"
  )
    return (
      <section className={css.page}>
        <h1>Calls paused</h1>
        <HistoryLine key={identity} health={health} />
      </section>
    );
  const history = health?.state === "on" && health.sim !== "ask";
  const key = [
    ctx.tenantId,
    ctx.personId,
    ctx.sessionId,
    ctx.role,
    week,
    history,
  ].join(":");
  return (
    <div className={css.page}>
      <header>
        <h1>{week ? "This week’s calls" : "Today’s calls"}</h1>
        {/* Over the list: what loads under it never moves it from under a finger. */}
        <nav className={css.section} aria-label="Which calls">
          <ScreenLink
            className={css.row}
            href={week ? "/dashboard" : CALLS_PATH}
          >
            <PhoneOutgoing size={20} />
            <strong className={css.info}>
              {week ? "Today’s calls" : "This week’s calls"}
            </strong>
            <ChevronRight />
          </ScreenLink>
        </nav>
        {health && (
          <div className={css.sub}>
            <HistoryLine key={identity} health={health} />
          </div>
        )}
      </header>
      <AnswersWaiting account={answerAccount(ctx)} />
      <Feed
        key={key}
        personId={ctx.personId}
        tenantId={ctx.tenantId}
        week={week}
        history={history}
        health={health}
        manager={!limited && can(ctx.role, "leads.manage")}
      />
      <nav className={css.section} aria-label="More about calls">
        {!limited && (
          <>
            <ScreenLink className={css.row} href="/coaching">
              <MessagesSquare size={20} />
              <strong className={css.info}>Coaching</strong>
              <ChevronRight />
            </ScreenLink>
            <ScreenLink className={css.row} href={CALLS_PATH + "?view=reports"}>
              <FileText size={20} />
              <strong className={css.info}>Reports</strong>
              <ChevronRight />
            </ScreenLink>
          </>
        )}
        {can(ctx.role, "members.manage") && (
          <ScreenLink className={css.row} href="/settings/team">
            <Smartphone size={20} />
            <strong className={css.info}>Your team</strong>
            <ChevronRight />
          </ScreenLink>
        )}
      </nav>
    </div>
  );
}

/** What was put off with "Later", in one line: the newest call, by name. */
function AnswersWaiting({ account }: { account: string | null }) {
  const go = useGo();
  const waiting = useLaterAnswers(account);
  const first = waiting[0];
  if (!first) return null;
  return (
    <button
      type="button"
      className={`${css.row} ${css.waiting}`}
      data-sx-feature="home_answer_later"
      onClick={() => {
        handOverAnswer(first.leadId);
        go("/leads");
      }}
    >
      <strong className={css.info}>
        {displayName(first.name)}: how did it go?
      </strong>
      {waiting.length > 1 && <small>{waiting.length} waiting</small>}
      <ChevronRight aria-hidden />
    </button>
  );
}

function Feed({
  tenantId,
  personId,
  week,
  history,
  health,
  manager,
}: Account & {
  week: boolean;
  history: boolean;
  health: Health | null;
  manager: boolean;
}) {
  const [day, setDay] = useState<Day | null>(null);
  const [failed, setFailed] = useState(false);
  const [groups, setGroups] = useState<Group[]>([]);
  const [phones, setPhones] = useState<TeamPhone[]>([]);
  const [version, reload] = useState(0);
  const [limit, setLimit] = useState(30);
  const retry = () => reload((value) => value + 1);
  useEffect(() => {
    const account = { tenantId, personId };
    const controller = new AbortController();
    const signal = controller.signal;
    const problem = (e: unknown) => {
      if (signal.aborted) return;
      setFailed(true);
      if (e instanceof AccountChanged) {
        controller.abort();
        setDay(null);
        setGroups([]);
        setPhones([]);
      }
    };
    const reads: Promise<void>[] = [
      read<Day>(base + "company-calls", account, signal, {
        "X-Call-History": history ? "on" : "off",
        "X-Call-Period": week ? "week" : "today",
      }).then((value) => {
        if (!signal.aborted) setDay(value);
      }),
    ];
    if (history)
      reads.push(
        read<Account & { groups: Group[] }>(
          base + "waiting-calls",
          account,
          signal,
        ).then((value) => {
          if (!signal.aborted) setGroups(value.groups);
        }),
      );
    if (manager)
      reads.push(
        readPhones(account, signal).then((value) => {
          if (!signal.aborted)
            setPhones(value.filter((p) => p.state === "silent"));
        }),
      );
    void Promise.all(
      reads.map((read) =>
        read.catch((e) => {
          problem(e);
          return false;
        }),
      ),
    ).then((results) => {
      if (!signal.aborted && !results.includes(false)) setFailed(false);
    });
    const refresh = () => {
      if (!document.hidden) retry();
    };
    const tick = setInterval(refresh, 60000);

    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller.abort();
      clearInterval(tick);

      window.removeEventListener("online", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [tenantId, personId, history, health, manager, week, version]);
  const calls = day?.calls ?? [];
  const connected = calls.filter((c) => c.outcome === "connected");
  const seconds = connected.reduce(
    (n, c) => (c.seconds > 0 ? n + c.seconds : n),
    0,
  );
  const first = calls.find((c) => c.ask);
  return (
    <>
      {failed && (
        <div role="status">
          {day
            ? "Couldn’t update all calls. Showing previous results."
            : "Couldn’t update all calls."}{" "}
          <Button onClick={retry}>Try again</Button>
        </div>
      )}
      {!day && !failed && <CallRowsSkeleton label="Loading calls" />}
      {day && (
        <dl className={css.stats}>
          <div>
            <dt>Calls</dt>
            <dd>{calls.length}</dd>
          </div>
          <div>
            <dt>Leads reached</dt>
            <dd>{new Set(connected.map((c) => c.leadId)).size}</dd>
          </div>
          {seconds > 0 && (
            <div>
              <dt>Talk time</dt>
              <dd>{duration(seconds)}</dd>
            </div>
          )}
          <div>
            <dt>Follow-ups due</dt>
            <dd>{day.due}</dd>
          </div>
        </dl>
      )}
      {phones.length > 0 && (
        <div className={css.section}>
          <h2>
            <Smartphone size={18} />
            No update for a day
          </h2>
          <p>{phones.map((p) => displayName(p.name)).join(", ")}</p>
        </div>
      )}
      {groups.map((group) => (
        <Choose
          key={group.ref}
          group={group}
          account={{ tenantId, personId }}
          onSaved={() => {
            setGroups((previous) =>
              previous.filter((g) => g.ref !== group.ref),
            );
            retry();
          }}
          onAccountChanged={() => {
            setGroups([]);
            setDay(null);
            setPhones([]);
            retry();
          }}
        />
      ))}
      {day &&
        (calls.length ? (
          <section className={css.section}>
            <h2 className={css.good}>
              <CheckCheck size={18} />
              {day.team
                ? "Team calls"
                : history
                  ? "Saved to leads automatically"
                  : "Saved to leads"}
            </h2>
            <div className={css.card}>
              {calls.slice(0, limit).map((call) => (
                <CallRow
                  key={call.id}
                  call={call}
                  primary={first === call}
                  week={week}
                />
              ))}
            </div>
            {calls.length > limit && (
              <Button onClick={() => setLimit(limit + 30)}>
                Show more calls
              </Button>
            )}
          </section>
        ) : (
          <section className={css.card}>
            <div className={css.item}>
              <h2>{day.team ? "No team calls yet" : "No calls yet"}</h2>
              <p className={css.sub}>
                {history
                  ? "Calls with your company’s leads will appear here after your phone checks."
                  : "Open a lead and tap Log a call. Saved calls will appear here."}
              </p>
              <ScreenLink className={css.row} href="/leads">
                Open leads <ArrowRight size={18} />
              </ScreenLink>
            </div>
          </section>
        ))}
    </>
  );
}

function CallRow({
  call: c,
  primary,
  week,
}: {
  call: Call;
  primary: boolean;
  week: boolean;
}) {
  const go = useGo();
  const attach = !useCompanyArea() && c.attach;
  const when = new Date(c.at);
  const Icon =
    c.direction === "incoming"
      ? PhoneIncoming
      : c.direction === "outgoing"
        ? PhoneOutgoing
        : PhoneMissed;
  const result =
    c.outcome === "connected"
      ? "Connected"
      : c.outcome === "unanswered"
        ? "No answer"
        : "Outcome pending";
  return (
    <article className={css.item}>
      <button
        className={css.row}
        type="button"
        onClick={() => {
          handOverLead(c.leadId, false, c.at, true);
          go("/leads");
        }}
      >
        <Initials name={c.name} id={c.leadId} size={46} />
        <span className={css.info}>
          <strong>{displayName(c.name)}</strong>
          <small>
            {[c.company, c.stage, c.seller && displayName(c.seller)]
              .filter(Boolean)
              .join(" · ")}
          </small>
          {!c.ask && c.direction !== "missed" && result !== c.stage && (
            <small>{result}</small>
          )}
        </span>
        <span className={css.when}>
          <time dateTime={c.at}>
            {week && weekday.format(when) + " "}
            {clock.format(when)}
          </time>
          <small className={css.callLine}>
            {c.seconds > 0 && (
              <time
                dateTime={`PT${c.seconds}S`}
                aria-label={duration(c.seconds)}
              >
                {Math.floor(c.seconds / 60)}:
                {String(c.seconds % 60).padStart(2, "0")}
              </time>
            )}
            <Icon aria-hidden="true" size={15} />
            <span className="visually-hidden">{direction(c.direction)}</span>
          </small>
        </span>
      </button>
      {(c.ask || attach) && (
        <div className={css.actions}>
          {c.ask && (
            <Button
              variant={primary ? "primary" : "secondary"}
              onClick={() => {
                handOverAnswer(c.leadId, c.at);
                go("/leads");
              }}
            >
              How did it go? <ArrowRight size={17} />
            </Button>
          )}
          {attach && <CallRecordingAttach leadId={c.leadId} eventId={c.id} />}
        </div>
      )}
    </article>
  );
}

function Choose({
  account,
  group,
  onSaved,
  onAccountChanged,
}: {
  account: Account;
  group: Group;
  onSaved: () => void;
  onAccountChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function save(id: string) {
    if (busy) return;
    setBusy(true);
    try {
      const response = await fetch(
        base +
          "waiting-calls/" +
          encodeURIComponent(group.ref) +
          "/" +
          encodeURIComponent(id),
        {
          method: "POST",
          headers: sender(account),
          credentials: "same-origin",
          redirect: "error",
          cache: "no-store",
        },
      );
      checkAccess(response);
      onSaved();
    } catch (e) {
      if (e instanceof AccountChanged) onAccountChanged();
      setFailed(true);
      setBusy(false);
    }
  }
  return (
    <section className={css.card}>
      <div className={css.item}>
        <h2>Which lead was this?</h2>
        {group.calls.map((c, i) => (
          <p className={css.sub} key={i}>
            {date.format(new Date(c.at))} · {clock.format(new Date(c.at))} ·{" "}
            {direction(c.direction)} · {duration(c.seconds)}
          </p>
        ))}
        <p>
          {group.leads.length
            ? "We’ll remember your choice for this number."
            : "This call is waiting for a matching lead. Ask your administrator to check your leads."}
        </p>
        {group.leads.map((l) => (
          <Button key={l.id} disabled={busy} onClick={() => void save(l.id)}>
            {displayName(l.name)}
            {l.company && " · " + l.company}
          </Button>
        ))}
        {failed && <p role="alert">Couldn’t save the choice. Try again.</p>}
      </div>
    </section>
  );
}
