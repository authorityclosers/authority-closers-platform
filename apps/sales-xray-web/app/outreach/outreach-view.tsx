"use client";

/**
 * Outreach: what the team sent to its leads, by whom, and who answered. Four
 * figures of the period stand on top and are the filters too (a tap on
 * Replied lists those who replied). Under them one row of picks (whose,
 * which channel, by lead or by message) and the list: a table on a computer,
 * two-line rows on a phone. The filters live in the address. A seller's view
 * is their own: the By pick is locked to them.
 */
import { controlChoiceValue } from "../ui/kit";
import {
  ChevronDown,
  Handshake,
  Lock,
  Mail,
  MessageSquareText,
  MessagesSquare,
  Reply,
  Send,
  UserRound,
  UsersRound,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";

import { ChannelMark } from "../chats/channel-mark";
import { CHANNELS } from "../chats/chats-client";
import { CallGlyph } from "../leads/brand-glyphs";
import { handOverLead } from "../leads/lead-handoff";
import { readTeam } from "../leads/leads-client";
import { leaveAtRow, useBackAtRow } from "../leads/notes/left-at";
import { PillSwitch } from "../organisation/family";
import { SlideText } from "../report-library/call-parts";
import { Avatar } from "../ui/kit";
import {
  OutreachError,
  outreachSearch,
  readOutreach,
  readSenders,
  type OutreachLeadRow,
  type OutreachPage,
  type OutreachQuery,
  type TouchView,
} from "./outreach-client";
import {
  CHANNEL_NAMES,
  channelCounts,
  pastLimit,
  senderNames,
  statusWords,
  teamDay,
  whatWords,
  whenParts,
  whenWords,
} from "./outreach-words";
import styles from "./outreach.module.css";

/** The photo of the person who sent it; an app that sent it has none. */
const photoOf = (touch: TouchView | undefined) =>
  touch?.sender_type === "person" && touch.person_id
    ? `/v1/people/${encodeURIComponent(touch.person_id)}/photo`
    : undefined;

const ICONS: Record<string, ReactNode> = {
  sms: <MessageSquareText aria-hidden="true" />,
  email: <Mail aria-hidden="true" />,
  call: <CallGlyph size={16} />,
  in_person: <Handshake aria-hidden="true" />,
  other: <Send aria-hidden="true" />,
};

type Period = "today" | "week" | "month";
type Hero = OutreachPage["hero"];

const count = (value: number, one: string, many: string) =>
  `${value.toLocaleString("en-IN")} ${value === 1 ? one : many}`;

/** "142 calls and messages · 38 leads · 9 replied", for a screen reader. */
export function heroWords(hero: Hero): string {
  return [
    count(hero.touches, "call or message", "calls and messages"),
    count(hero.leads, "lead", "leads"),
    `${hero.replied.toLocaleString("en-IN")} replied`,
  ].join(" · ");
}

/** The filter the address says. */
export function queryFrom(search: URLSearchParams): OutreachQuery {
  const replied = search.get("replied");
  return {
    view: search.get("view") === "touches" ? "touches" : "leads",
    by: search.get("by"),
    channel: search.get("channel"),
    from: search.get("from"),
    to: search.get("to"),
    replied: replied === "replied" || replied === "no_reply" ? replied : "any",
    over: search.get("over") === "true",
  };
}

/** Which period pill a from/to pair is (none for a custom range). */
export function periodOf(
  query: OutreachQuery,
  now = Date.now(),
): Period | null {
  if (!query.from && !query.to) return "week";
  const today = teamDay(now);
  if (query.from === today && (query.to ?? today) === today) return "today";
  if (query.from === teamDay(now, 29) && (query.to ?? today) === today)
    return "month";
  if (query.from === teamDay(now, 6) && (query.to ?? today) === today)
    return "week";
  return null;
}

const periodRange = (period: Period, now = Date.now()) =>
  period === "today"
    ? { from: teamDay(now), to: teamDay(now) }
    : period === "month"
      ? { from: teamDay(now, 29), to: teamDay(now) }
      : { from: null, to: null };

/** WhatsApp, Messenger and Instagram show their own marks. */
function ChannelTile({
  channel,
  size = 20,
}: {
  channel: string;
  size?: number;
}) {
  const app = CHANNELS.find((item) => item === channel);
  return (
    <span
      className={styles.channelTile}
      data-channel={channel}
      title={CHANNEL_NAMES[channel]}
    >
      {app ? (
        <ChannelMark channel={app} size={size} />
      ) : (
        (ICONS[channel] ?? ICONS.other)
      )}
    </span>
  );
}

function TouchChips({ touch }: { touch: TouchView }) {
  return (
    <>
      {touch.replied_at ? (
        <span className={styles.chip} data-tone="good">
          <Reply aria-hidden="true" />
          Replied
        </span>
      ) : /* A call has no delivery state to show (v1.95 judge). */
      touch.channel === "call" ? null : (
        <span
          className={styles.chip}
          data-tone={touch.status === "failed" ? "red" : undefined}
        >
          {statusWords(touch.status)}
        </span>
      )}
      {pastLimit(touch) ? (
        <span className={styles.chip} data-tone="amber">
          {touch.override_by_name
            ? `Sent anyway by ${touch.override_by_name}`
            : "Past a limit"}
        </span>
      ) : null}
      {!touch.counted && touch.initiated === "reply" ? (
        <span className={styles.chip}>Reply, not counted</span>
      ) : null}
    </>
  );
}

/** One message a lead received, inside its lead: when, what, by whom. */
function TouchLine({ touch }: { touch: TouchView }) {
  return (
    <li className={styles.touch}>
      <ChannelTile channel={touch.channel} />
      <span className={styles.touchWhat}>{whatWords(touch)}</span>
      <span className={styles.touchMeta}>
        {whenWords(touch.sent_at)} · {touch.by_name}
      </span>
      <span className={styles.chips}>
        <TouchChips touch={touch} />
      </span>
    </li>
  );
}

/** Opens the lead on Leads; its Back comes back here. A new tab still works. */
function useOpenLead() {
  const router = useRouter();
  return (leadId: string, row: string) =>
    (event: MouseEvent<HTMLAnchorElement>) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      )
        return;
      event.preventDefault();
      leaveAtRow(row);
      handOverLead(leadId, false, null, true);
      router.push("/leads");
    };
}

/** By message: one message as a row that opens its lead. A phone reads it
 *  as lines ("To Kavya Iyer · by Anjali · Today 11:02 am"); a laptop as
 *  columns (Message · To · By · When · Status). */
export function MessageRow({ touch }: { touch: TouchView }) {
  const to = touch.lead_name || "A lead";
  const when = whenWords(touch.sent_at);
  const openLead = useOpenLead();
  return (
    <li data-left-row={touch.touch_id}>
      <Link
        data-sx-feature="outreach_message_row_message"
        className={styles.messageRow}
        href={`/leads?lead=${encodeURIComponent(touch.lead_id)}`}
        aria-label={`${whatWords(touch)}, to ${to}, by ${touch.by_name}, ${when}`}
        onClick={openLead(touch.lead_id, touch.touch_id)}
      >
        <ChannelTile channel={touch.channel} />
        <span className={styles.messageText}>
          <span className={styles.touchWhat}>{whatWords(touch)}</span>
          <span className={styles.touchMeta}>
            To {to} · by {touch.by_name} · {when}
          </span>
          <span className={`${styles.chips} ${styles.narrowOnly}`}>
            <TouchChips touch={touch} />
          </span>
        </span>
        <span className={styles.col}>
          <Avatar name={to} size={24} />
          <span>{to}</span>
        </span>
        <span className={styles.col}>
          <Avatar name={touch.by_name} photoUrl={photoOf(touch)} size={20} />
          <span>{touch.by_name}</span>
        </span>
        <span className={`${styles.col} ${styles.colWhen}`}>{when}</span>
        <span className={`${styles.col} ${styles.chips}`}>
          <TouchChips touch={touch} />
        </span>
      </Link>
    </li>
  );
}

/** "Added by Anjali" for a person, "From Meta Ads: …" for a source. */
const fromWords = (row: OutreachLeadRow) =>
  !row.added_by_name
    ? null
    : row.added_by_person_id
      ? `Added by ${row.added_by_name}`
      : `From ${row.added_by_name}`;

/** When the last one went, in words that a narrow column sets day over time. */
function When({ at }: { at: string }) {
  const { day, comma, clock } = whenParts(at);
  return (
    <>
      {day}
      {comma ? <span className={styles.leadComma}>{comma}</span> : null}{" "}
      <span className={styles.leadClock}>{clock}</span>
    </>
  );
}

function LeadCard({ row }: { row: OutreachLeadRow }) {
  const channels = channelCounts(row);
  const used =
    channels ??
    [...new Set(row.received.map((touch) => touch.channel))].map((channel) => ({
      channel,
      count: 0,
    }));
  const senders = senderNames(row.received);
  const from = fromWords(row);
  const openLead = useOpenLead();
  return (
    <li className={styles.lead} data-left-row={row.lead_id}>
      <details className={styles.leadDetails}>
        <summary
          data-sx-feature="outreach_lead_card_no_reply"
          data-replied={row.replied ? "" : undefined}
        >
          <span className={styles.leadFace}>
            <Avatar name={row.name} size={36} />
          </span>
          <span className={styles.leadText}>
            <span className={styles.leadName}>
              <SlideText>{row.name}</SlideText>
            </span>
            {from ? <span className={styles.leadFrom}>{from}</span> : null}
          </span>
          <span
            className={styles.leadSent}
            aria-label={count(
              row.touches,
              "call or message",
              "calls and messages",
            )}
          >
            {used.map(({ channel, count: times }) => (
              <span key={channel} className={styles.sentMark}>
                <ChannelTile channel={channel} size={18} />
                {times || null}
              </span>
            ))}
            {channels ? null : <span>{row.touches}</span>}
          </span>
          <span className={styles.leadWhen}>
            {row.last_touch_at ? <When at={row.last_touch_at} /> : "Not yet"}
          </span>
          <span className={styles.leadBy}>
            {senders.length ? (
              <>
                <Avatar
                  name={senders[0]}
                  photoUrl={photoOf(
                    row.received.find((touch) => touch.by_name === senders[0]),
                  )}
                  size={20}
                />
                <span className={styles.leadByName}>
                  {senders[0].split(" ")[0]}
                  {senders.length > 1 ? ` +${senders.length - 1}` : ""}
                </span>
              </>
            ) : null}
          </span>
          <span
            className={styles.leadReply}
            data-replied={row.replied ? "" : undefined}
          >
            {row.replied ? <Reply aria-hidden="true" /> : null}
            {/* Nothing sent yet: there is no answer to wait for. */}
            {row.replied ? "Replied" : row.touches ? "No reply" : null}
          </span>
          <ChevronDown className={styles.chevron} aria-hidden="true" />
        </summary>
        <div className={styles.received}>
          {row.received.length ? (
            <ol
              className={styles.touches}
              aria-label={`What ${row.name.split(" ")[0]} received`}
            >
              {[...row.received].reverse().map((touch) => (
                <TouchLine key={touch.touch_id} touch={touch} />
              ))}
            </ol>
          ) : (
            <p className={styles.quiet}>Nothing sent in this period.</p>
          )}
          <Link
            data-sx-feature="outreach_lead_card_open_lead"
            className={styles.openLead}
            href={`/leads?lead=${encodeURIComponent(row.lead_id)}`}
            onClick={openLead(row.lead_id, row.lead_id)}
          >
            Open lead
          </Link>
        </div>
      </details>
    </li>
  );
}

type Option = { value: string; label: string };

/** A pill that is a native select: the phone's own picker, labelled. */
function SelectPill({
  feature,
  label,
  icon,
  value,
  options,
  onChange,
  locked,
}: {
  feature: string;
  label: string;
  icon: ReactNode;
  value: string;
  options: readonly Option[];
  onChange: (value: string) => void;
  locked?: string;
}) {
  if (locked)
    return (
      <span className={styles.selectPill} data-locked="">
        <Lock aria-hidden="true" />
        <span>
          {label}: {locked}
        </span>
      </span>
    );
  const shown = options.find((option) => option.value === value);
  return (
    <label
      className={styles.selectPill}
      data-set={value && value !== options[0]?.value ? "" : undefined}
    >
      {icon}
      <span>{shown?.label ?? options[0]?.label}</span>
      <ChevronDown aria-hidden="true" />
      <select
        data-sx-feature={feature}
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {options.map((option) => (
          <option
            key={option.value}
            value={option.value}
            data-sx-value={controlChoiceValue(
              {
                "": "all",
                call: "call",
                whatsapp: "whatsapp",
                sms: "sms",
                email: "email",
              },
              option.value,
            )}
          >
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

const CHANNEL_OPTIONS: readonly Option[] = [
  { value: "", label: "All channels" },
  { value: "whatsapp", label: "WhatsApp" },
  { value: "sms", label: "SMS" },
  { value: "email", label: "Email" },
  { value: "call", label: "Calls" },
];

/** One figure of the period and the filter it stands for. */
function Figure({
  feature,
  label,
  value,
  note,
  tone,
  on,
  onPick,
}: {
  feature: string;
  label: string;
  value: number | null;
  note: string;
  tone?: "good" | "amber";
  on: boolean;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      className={styles.figure}
      data-sx-feature={feature}
      data-tone={value ? tone : undefined}
      aria-pressed={on}
      onClick={onPick}
    >
      <span className={styles.figureLabel}>{label}</span>
      <strong
        className={styles.figureValue}
        data-wait={value === null || undefined}
      >
        {value === null ? "0" : value.toLocaleString("en-IN")}
      </strong>
      <small className={styles.figureNote}>{note}</small>
    </button>
  );
}

/** "12 %" of the leads reached; nothing while there is nobody. */
const shareOf = (part: number, whole: number) =>
  whole ? `${Math.round((part / whole) * 100)}% of leads` : "No leads yet";

/** The list's own shape while it is read. */
export function OutreachGhost() {
  return (
    <div className={styles.list} aria-busy="true" aria-label="Loading outreach">
      {Array.from({ length: 7 }, (_, index) => (
        <span key={index} className={styles.ghostRow} aria-hidden="true">
          <i />
          <b />
          <u />
        </span>
      ))}
    </div>
  );
}

export function OutreachView() {
  const router = useRouter();
  const pathname = usePathname();
  const address = useSearchParams()?.toString() ?? "";
  // A tap shows at once; the address follows a moment later.
  const [asked, setAsked] = useState<{ from: string; to: string } | null>(null);
  if (asked && asked.to === address && asked.from !== address) setAsked(null);
  const wanted = asked?.from === address ? asked.to : address;
  const query = useMemo(() => queryFrom(new URLSearchParams(wanted)), [wanted]);
  // The last answer stays on screen until the next one is in, so a filter
  // never empties the page under the finger.
  const [answer, setAnswer] = useState<{
    key: string;
    page: OutreachPage | null;
    error: string | null;
  } | null>(null);
  const [more, setMore] = useState<{
    key: string;
    leads: OutreachLeadRow[];
    touches: TouchView[];
    cursor: string | null;
  } | null>(null);
  // The period's figures without the reply and limit filters: what the four
  // figures say whichever of them is picked.
  const [figures, setFigures] = useState<{ key: string; hero: Hero } | null>(
    null,
  );
  const [attempt, setAttempt] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [people, setPeople] = useState<Option[]>([]);
  const [senders, setSenders] = useState<Option[]>([]);

  const key = `${outreachSearch(query).toString()}#${attempt}`;
  const narrowed = query.replied !== "any" || !!query.over;
  const plain: OutreachQuery = {
    ...query,
    view: "leads",
    replied: "any",
    over: false,
    cursor: null,
  };
  const figuresKey = `${outreachSearch(plain).toString()}#${attempt}`;
  useEffect(() => {
    const control = new AbortController();
    readOutreach(query, control.signal).then(
      (next) => {
        if (control.signal.aborted) return;
        setAnswer({ key, page: next, error: null });
        if (!narrowed) setFigures({ key: figuresKey, hero: next.hero });
      },
      (reason: unknown) => {
        if (control.signal.aborted) return;
        setAnswer({
          key,
          page: null,
          error:
            reason instanceof OutreachError
              ? reason.message
              : "Outreach didn't load.",
        });
      },
    );
    return () => control.abort();
    // The query is the address; `key` names it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  // Opened with a reply or limit filter already on: the figures are read once.
  const figuresHere = figures?.key === figuresKey;
  useEffect(() => {
    if (!narrowed || figuresHere) return;
    const control = new AbortController();
    readOutreach({ ...plain, limit: 1 }, control.signal).then(
      (next) => {
        if (!control.signal.aborted)
          setFigures({ key: figuresKey, hero: next.hero });
      },
      () => undefined,
    );
    return () => control.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [figuresKey, narrowed, figuresHere]);

  const settled = answer?.key === key;
  const error = settled ? answer.error : null;
  const kept =
    answer?.page && answer.page.filter.view === (query.view ?? "leads")
      ? answer.page
      : null;
  const page = error ? null : kept;
  const extra =
    more?.key === key
      ? more
      : { key, leads: [], touches: [], cursor: page?.next_cursor ?? null };

  const locked = answer?.page?.filter.locked_to_self === true;
  const known = !!answer?.page;
  // The By choices: the team and the outside senders, for whoever sees them.
  useEffect(() => {
    if (!known || locked) return;
    const control = new AbortController();
    readTeam(control.signal).then(
      (team) =>
        setPeople(
          team.reps.map((rep) => ({
            value: `person:${rep.person_id}`,
            label: rep.name,
          })),
        ),
      () => undefined,
    );
    readSenders(control.signal).then(
      (found) =>
        setSenders(
          found.map((sender) => ({
            value: `sender:${sender.sender_id}`,
            label: sender.label,
          })),
        ),
      () => undefined,
    );
    return () => control.abort();
  }, [known, locked]);

  const go = (change: Partial<OutreachQuery>) => {
    const next = outreachSearch({ ...query, ...change, cursor: null });
    const text = next.toString();
    if (text === wanted) return;
    setAsked({ from: address, to: text });
    router.replace(text ? `${pathname}?${text}` : (pathname ?? "/outreach"), {
      scroll: false,
    });
  };

  const loadMore = async () => {
    if (!extra.cursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const next = await readOutreach({ ...query, cursor: extra.cursor });
      setMore({
        key,
        leads: [...extra.leads, ...next.leads],
        touches: [...extra.touches, ...next.touches],
        cursor: next.next_cursor,
      });
    } catch {
      // The button stays; a tap tries again.
    } finally {
      setLoadingMore(false);
    }
  };

  const period = periodOf(query);
  const byOptions: Option[] = [
    { value: "", label: "Everyone" },
    { value: "person:me", label: "Me" },
    ...people,
    ...senders,
  ];
  if (query.by && !byOptions.some((option) => option.value === query.by))
    byOptions.push({ value: query.by, label: "Chosen" });

  const leads = page ? [...page.leads, ...extra.leads] : [];
  const touches = page ? [...page.touches, ...extra.touches] : [];
  // While the plain figures are on their way, an unfiltered answer has them.
  const hero = figuresHere
    ? figures.hero
    : settled && !narrowed
      ? (answer.page?.hero ?? null)
      : null;
  const everyone = query.replied === "any" && !query.over;
  const byMessage = query.view === "touches";
  const list = useRef<HTMLDivElement>(null);
  useBackAtRow(list, leads.length + touches.length > 0);

  return (
    <div className={styles.page} ref={list}>
      <h2 className={styles.srOnly}>
        {hero ? heroWords(hero) : "Outreach in this period"}
      </h2>
      <div className={styles.period}>
        <PillSwitch
          label="Period"
          value={period ?? "week"}
          options={[
            { key: "today", label: "Today" },
            { key: "week", label: "7 days" },
            { key: "month", label: "30 days" },
          ]}
          onChange={(next) => go(periodRange(next))}
        />
      </div>

      {/* A figure opens what it counts: leads, or for Past a limit the calls
          and messages themselves. */}
      <div className={styles.figures} role="group" aria-label="Show">
        <Figure
          feature="outreach_figure_reached"
          label="Reached"
          value={hero ? hero.leads : null}
          note={
            hero
              ? [
                  count(hero.touches, "call or message", "calls and messages"),
                  hero.leads_added
                    ? `${count(hero.leads_added, "lead", "leads")} added`
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · ")
              : "Calls and messages"
          }
          on={everyone}
          onPick={() => go({ replied: "any", over: false, view: "leads" })}
        />
        <Figure
          feature="outreach_filter_replied"
          label="Replied"
          value={hero ? hero.replied : null}
          note={hero ? shareOf(hero.replied, hero.leads) : "Leads"}
          tone="good"
          on={query.replied === "replied"}
          onPick={() =>
            go({
              replied: query.replied === "replied" ? "any" : "replied",
              over: false,
              view: "leads",
            })
          }
        />
        <Figure
          feature="outreach_filter_no_reply"
          label="No reply"
          value={hero ? Math.max(0, hero.leads - hero.replied) : null}
          note={
            hero
              ? shareOf(Math.max(0, hero.leads - hero.replied), hero.leads)
              : "Leads"
          }
          on={query.replied === "no_reply"}
          onPick={() =>
            go({
              replied: query.replied === "no_reply" ? "any" : "no_reply",
              over: false,
              view: "leads",
            })
          }
        />
        <Figure
          feature="outreach_main_past_a_limit"
          label="Past a limit"
          value={hero ? hero.past_limit : null}
          note="Calls and messages"
          tone="amber"
          on={!!query.over}
          onPick={() =>
            go({
              over: !query.over,
              replied: "any",
              view: query.over ? "leads" : "touches",
            })
          }
        />
      </div>

      <div className={styles.picks} role="group" aria-label="Filters">
        <SelectPill
          feature="outreach_filter_sender"
          label="By"
          icon={<UserRound aria-hidden="true" />}
          value={query.by ?? ""}
          options={byOptions}
          locked={locked ? "You" : undefined}
          onChange={(by) => go({ by: by || null })}
        />
        <SelectPill
          feature="outreach_filter_channel"
          label="Channel"
          icon={<Send aria-hidden="true" />}
          value={query.channel ?? ""}
          options={CHANNEL_OPTIONS}
          onChange={(channel) => go({ channel: channel || null })}
        />
        <div className={styles.viewSwitch} role="group" aria-label="List">
          <button
            type="button"
            data-sx-feature="outreach_view_by_lead"
            aria-pressed={!byMessage}
            title="By lead"
            onClick={() => go({ view: "leads" })}
          >
            <UsersRound aria-hidden="true" />
            <span>By lead</span>
          </button>
          <button
            type="button"
            data-sx-feature="outreach_view_by_message"
            aria-pressed={byMessage}
            title="By message"
            onClick={() => go({ view: "touches" })}
          >
            <MessagesSquare aria-hidden="true" />
            <span>By message</span>
          </button>
        </div>
      </div>

      {error ? (
        <div className={`${styles.list} ${styles.empty}`} role="alert">
          <p className={styles.emptyTitle}>Outreach didn&apos;t load</p>
          <p className={styles.quiet}>{error}</p>
          <button
            data-sx-feature="outreach_main_try_again"
            type="button"
            className={styles.retry}
            onClick={() => setAttempt((value) => value + 1)}
          >
            Try again
          </button>
        </div>
      ) : !page ? (
        <OutreachGhost />
      ) : byMessage ? (
        touches.length ? (
          <div className={styles.list} aria-busy={!settled || undefined}>
            <div className={styles.messageHead} aria-hidden="true">
              <span />
              <span>Message</span>
              <span>To</span>
              <span>By</span>
              <span>When</span>
              <span>Status</span>
            </div>
            <ol className={styles.messages}>
              {touches.map((touch) => (
                <MessageRow key={touch.touch_id} touch={touch} />
              ))}
            </ol>
          </div>
        ) : (
          <Empty
            narrowed={narrowed || !!query.channel || !!query.by}
            month={period === "month"}
            go={go}
          />
        )
      ) : leads.length ? (
        <div className={styles.list} aria-busy={!settled || undefined}>
          <div className={styles.leadHead} aria-hidden="true">
            <span />
            <span>Lead</span>
            <span>Calls and messages</span>
            <span>Last</span>
            <span>By</span>
            <span>Reply</span>
            <span />
          </div>
          <ul className={styles.leads}>
            {leads.map((row) => (
              <LeadCard key={row.lead_id} row={row} />
            ))}
          </ul>
        </div>
      ) : (
        <Empty
          narrowed={narrowed || !!query.channel || !!query.by}
          month={period === "month"}
          go={go}
        />
      )}

      {page && settled && extra.cursor ? (
        <button
          data-sx-feature="outreach_main_load_more"
          data-sx-kind="more"
          type="button"
          className={styles.more}
          disabled={loadingMore}
          onClick={() => void loadMore()}
        >
          {loadingMore ? "Loading…" : "Show more"}
        </button>
      ) : null}
    </div>
  );
}

/** Nothing here, and the one step that would show something. */
function Empty({
  narrowed,
  month,
  go,
}: {
  narrowed: boolean;
  month: boolean;
  go: (change: Partial<OutreachQuery>) => void;
}) {
  return (
    <div className={`${styles.list} ${styles.empty}`}>
      <span className={styles.emptyMark} aria-hidden="true">
        <Send />
      </span>
      <p className={styles.emptyTitle}>
        {narrowed ? "Nothing matches" : "Nothing sent in this period"}
      </p>
      {narrowed ? (
        <button
          type="button"
          className={styles.retry}
          data-sx-feature="outreach_empty_clear"
          onClick={() =>
            go({ replied: "any", over: false, channel: null, by: null })
          }
        >
          Clear filters
        </button>
      ) : month ? (
        <Link
          className={styles.retry}
          data-sx-feature="outreach_empty_open_leads"
          href="/leads"
        >
          Open leads
        </Link>
      ) : (
        <button
          type="button"
          className={styles.retry}
          data-sx-feature="outreach_empty_month"
          onClick={() => go(periodRange("month"))}
        >
          Show 30 days
        </button>
      )}
    </div>
  );
}
