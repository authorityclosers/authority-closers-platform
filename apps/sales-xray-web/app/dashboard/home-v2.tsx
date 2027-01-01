"use client";

/**
 * Home that is worth opening (owner, 27 Oct 2026: Home is "an ugly screen"
 * for an existing user and for a new one; a returning user should see data
 * they recognise, a new user "something very interesting").
 *
 * A returning seller sees, before Today: where they left off (the lead or
 * Report they last opened on this phone) and their last calls, phone and
 * saved, each one tap to open; after Today, their recent activity on leads
 * (notes, stage moves, outcomes, meetings, messages). A brand-new workspace
 * sees a short start: three steps with progress, a sample report to open and
 * one clear first action. Every number shown is real; the sample is labelled.
 */

import {
  ArrowRightLeft,
  AudioLines,
  CalendarClock,
  ChevronRight,
  Clock,
  FileUp,
  MessageCircle,
  NotebookPen,
  Phone,
  PhoneCall,
  Sparkles,
  UserPlus,
  Smartphone,
  SmilePlus,
  Store,
  UserRound,
  UsersRound,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import {
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import { storyHref, type LibrarySubmission } from "../acquisition-client";
import {
  CallRows,
  mergeCalls,
  rowFromActivity,
  rowFromSaved,
  shortWhen,
  useGo,
  weekCalls,
  type WeekActivity,
} from "../calls/call-rows";
import { CallRowsSkeleton } from "../calls/call-rows-skeleton";
import { displayName } from "../display-name";
import { useIPhoneApp } from "../in-app-client";
import { useFaceAsk } from "../people/choose-face-once";
import { eventText, linesHere } from "../leads/event-text";
import { handOverLead } from "../leads/lead-handoff";
import { ago, type ActivityItem } from "../leads/leads-client";
import { callLogStatus, inPhoneApp } from "../leads/native-phone";
import { PHONE_APP_HREF } from "../leads/phone-app-flag";
import { onPickUp, pickUpFrom, readPickUp } from "../pick-up";
import { useWorkspaceAccess } from "../workspace-access";
import { HomeRail } from "./home-rail";
import { SetupStep } from "./setup-step";
import styles from "./home-v2.module.css";
import homeStyles from "./sales-home.module.css";

/* ---------- Pick up where you left off ---------- */

export { pickUpFrom, rememberOpened, type Opened } from "../pick-up";

export function PickUp() {
  const go = useGo();
  const access = useWorkspaceAccess();
  const raw = useSyncExternalStore(onPickUp, readPickUp, () => null);
  const who = access?.context
    ? { person: access.context.personId, tenant: access.context.tenantId }
    : null;
  const item = pickUpFrom(raw, who);
  if (!item) return null;
  const lead = item.kind === "lead";
  const Icon = lead ? UserRound : AudioLines;
  return (
    <section className={styles.pickUp} aria-label="Pick up where you left off">
      <Link
        data-sx-feature="home_v2_pick_up_where_you"
        className={styles.pickUpRow}
        href={lead ? "/leads" : storyHref(item.id)}
        data-sx-action={lead ? "lead_open" : "report_open"}
        onClick={(click) => {
          if (!lead) return;
          click.preventDefault();
          handOverLead(item.id);
          go("/leads");
        }}
      >
        <span className={styles.tile} data-kind={item.kind} aria-hidden="true">
          <Icon size={18} />
        </span>
        <span className={styles.words}>
          <small>Pick up where you left off</small>
          <strong>{lead ? displayName(item.name) : item.name}</strong>
          <span>
            {lead ? "Lead" : "Report"} you opened {ago(item.at)}
          </span>
        </span>
        <ChevronRight size={18} aria-hidden="true" />
      </Link>
    </section>
  );
}

/* ---------- Recent calls ---------- */

/** Calls on Home; the rest are on Calls. */
export const RECENT_CALLS = 3;

export function HomeRecentCalls({
  week,
  saved,
  bare = false,
}: {
  week: WeekActivity;
  /** The latest saved calls Home already reads, or null while unknown. */
  saved: readonly LibrarySubmission[] | null;
  /** Just the rows, for Home's Recent block (it has its own heading). */
  bare?: boolean;
}) {
  const [now] = useState(() => new Date());
  if (bare && (week.status === "off" || week.status === "error"))
    return <p className={homeStyles.quiet}>Your calls show here.</p>;
  if (week.status === "off" || week.status === "error") return null;
  const rows =
    week.status === "ready"
      ? mergeCalls(
          weekCalls(week.items).map((item) => rowFromActivity(item)),
          (saved ?? []).map(rowFromSaved),
        ).slice(0, RECENT_CALLS)
      : [];
  if (bare)
    return week.status === "loading" ? (
      <CallRowsSkeleton label="Recent calls" />
    ) : rows.length ? (
      <CallRows
        rows={rows}
        now={now}
        days={false}
        label="Recent calls, newest first"
      />
    ) : (
      <p className={homeStyles.quiet}>
        No calls this week yet. Calls you make show here.
      </p>
    );
  if (week.status === "ready" && rows.length === 0) return null;
  return (
    <section className={homeStyles.block} aria-labelledby="recent-calls-title">
      <div className={homeStyles.head}>
        <h2 id="recent-calls-title">Recent calls</h2>
        <Link
          data-sx-feature="home_v2_all_calls"
          className={styles.more}
          href="/analysis/calls"
        >
          All calls
          <ChevronRight size={16} aria-hidden="true" />
        </Link>
      </div>
      {week.status === "loading" ? (
        <CallRowsSkeleton label="Recent calls" />
      ) : (
        <CallRows
          rows={rows}
          now={now}
          days={false}
          label="Recent calls, newest first"
        />
      )}
    </section>
  );
}

/* ---------- Recent activity ---------- */

export const RECENT_ACTIVITY = 4;

const ACTIVITY_ICONS: Record<string, LucideIcon> = {
  result: Phone,
  note: NotebookPen,
  stage: ArrowRightLeft,
  meeting: CalendarClock,
  message: MessageCircle,
  scheduled: Clock,
  assigned: UserPlus,
  reassigned: UserPlus,
  captured: Sparkles,
};

/** What happened on your leads lately, apart from the calls themselves. */
export function activityItems(week: WeekActivity): ActivityItem[] {
  if (week.status !== "ready") return [];
  return week.items.filter((item) => item.event.kind !== "call");
}

/** A line in the seller's own words; what someone else did keeps their name. */
export function activityLine(item: ActivityItem): string {
  const own = !["assigned", "reassigned", "captured"].includes(item.event.kind);
  return eventText(own ? { ...item.event, actor_name: "You" } : item.event)
    .title;
}

export function HomeActivity({
  week,
  bare = false,
}: {
  week: WeekActivity;
  /** Just the rows, for Home's Recent block (it has its own heading). */
  bare?: boolean;
}) {
  const go = useGo();
  const [now] = useState(() => new Date());
  const iPhone = useIPhoneApp();
  const items = linesHere(activityItems(week), iPhone).slice(
    0,
    RECENT_ACTIVITY,
  );
  if (bare && week.status === "loading")
    return <CallRowsSkeleton label="Activity" />;
  if (bare && items.length === 0)
    return (
      <p className={homeStyles.quiet}>
        Notes, messages and stage moves show here.
      </p>
    );
  if (week.status !== "ready" || items.length === 0) return null;
  const list = (
    <ol className={styles.activity} aria-label="Recent activity, newest first">
      {items.map((item) => {
        const Icon = ACTIVITY_ICONS[item.event.kind] ?? Clock;
        return (
          <li key={item.event_id}>
            <Link
              data-sx-feature="home_v2_leads_open"
              className={styles.activityRow}
              href="/leads"
              data-lead-row=""
              onClick={(click) => {
                click.preventDefault();
                handOverLead(item.lead_id, false, item.event.at);
                go("/leads");
              }}
            >
              <span
                className={styles.dot}
                data-kind={item.event.kind}
                aria-hidden="true"
              >
                <Icon size={15} />
              </span>
              <span className={styles.words}>
                <strong>{displayName(item.lead_name)}</strong>
                <span>{activityLine(item)}</span>
              </span>
              <time dateTime={item.event.at}>
                {shortWhen(item.event.at, now)}
              </time>
            </Link>
          </li>
        );
      })}
    </ol>
  );
  if (bare) return list;
  return (
    <section className={homeStyles.block} aria-labelledby="activity-title">
      <div className={homeStyles.head}>
        <h2 id="activity-title">Recent activity</h2>
        <Link
          data-sx-feature="home_v2_my_work"
          className={styles.more}
          href="/leads?tab=work"
        >
          My work
          <ChevronRight size={16} aria-hidden="true" />
        </Link>
      </div>
      {list}
    </section>
  );
}

/* ---------- A new workspace's start ---------- */

type StartDesk = {
  counts: { open: number };
  numbers: { calls: number };
  numbers_week?: { calls: number } | null;
  team_pool?: { open: number } | null;
};

export type StartStep = {
  key: "phone" | "leads" | "call" | "team";
  title: string;
  hint: string;
  href: string;
  icon: LucideIcon;
  done: boolean;
};

/** The first steps and whether each is done, from what the desk already says. */
export function startSteps(
  desk: StartDesk,
  phone: { inApp: boolean; logging: boolean },
  manager: boolean,
  iPhone = false,
): StartStep[] {
  const steps: StartStep[] = [
    // In the app, the permission step; in a browser, getting the app
    // (orchestrator for the owner, 27 Oct 2026).
    phone.inApp
      ? {
          key: "phone",
          title: "Allow call logging",
          hint: "See who you called, missed calls too",
          href: "/leads#phone-setup",
          icon: PhoneCall,
          done: phone.logging,
        }
      : {
          key: "phone",
          title: "Get the phone app",
          hint: "Calls and recordings log themselves",
          href: PHONE_APP_HREF,
          icon: Smartphone,
          done: false,
        },
    {
      key: "leads",
      title: "Add your leads",
      hint: "Import a sheet, or add one by hand",
      href: "/leads?import=file",
      icon: FileUp,
      done: desk.counts.open > 0 || (desk.team_pool?.open ?? 0) > 0,
    },
    {
      key: "call",
      title: "Make your first call",
      hint: "Tap Call on a lead; we log it",
      href: "/leads",
      icon: Phone,
      done: desk.numbers.calls > 0 || (desk.numbers_week?.calls ?? 0) > 0,
    },
  ];
  if (manager)
    steps.push({
      key: "team",
      title: "Add your team",
      hint: "Invite your sellers",
      href: "/settings/team?invite=1",
      icon: UsersRound,
      done: false,
    });
  // The iPhone app: it is the app already, and no app there can log calls.
  return iPhone ? steps.filter((step) => step.key !== "phone") : steps;
}

/** One proportion as a ring: the share of steps done (rule 13). */
function StartRing({ done, total }: { done: number; total: number }) {
  const r = 22;
  const length = 2 * Math.PI * r;
  return (
    <span
      className={styles.ring}
      role="img"
      aria-label={`${done} of ${total} done`}
    >
      <svg viewBox="0 0 56 56" aria-hidden="true">
        <circle className={styles.ringTrack} cx="28" cy="28" r={r} />
        {/* Nothing done draws no fill: a round cap alone reads as a dot. */}
        {done > 0 ? (
          <circle
            className={styles.ringFill}
            cx="28"
            cy="28"
            r={r}
            strokeDasharray={`${(done / total) * length} ${length}`}
          />
        ) : null}
      </svg>
      <span aria-hidden="true">
        {done}/{total}
      </span>
    </span>
  );
}

/** Whether this phone already logs work calls; false in a browser. */
function usePhoneLogging(): { inApp: boolean; logging: boolean } {
  const [state, setState] = useState({ inApp: false, logging: false });
  useEffect(() => {
    if (!inPhoneApp()) return;
    let alive = true;
    void callLogStatus().then((status) => {
      if (alive)
        setState({
          inApp: true,
          logging: Boolean(
            status?.on && status.access && status.state !== "signed_out",
          ),
        });
    });
    return () => {
      alive = false;
    };
  }, []);
  return state;
}

export const SAMPLE_REPORT_HREF = "/analysis/sample";
/**
 * The sample report card: its page is a fictional call written for new users,
 * analysed once and frozen, on the real report (analysis/sample, 27 Oct 2026).
 */
export const SAMPLE_REPORT_READY = true;

const STEP_NAME: Record<string, string> = {
  phone: "Phone",
  team: "Team",
};

/** What else a new company can set up, under its first steps: one thing at a
 *  time, each with one thing to press (home-rail.tsx). What is done is gone. */
export function SetupRail({
  desk,
  company,
  sample = SAMPLE_REPORT_READY,
}: {
  desk: StartDesk;
  /** What the company sells, or today's question for it. */
  company: ReactNode;
  sample?: boolean;
}) {
  const phone = usePhoneLogging();
  const steps = startSteps(desk, phone, true, useIPhoneApp()).filter(
    ({ key, done }) => key in STEP_NAME && !done,
  );
  return (
    <HomeRail
      id="start"
      label="Also to set up"
      plates={[
        { key: "company", name: "Company", icon: Store, body: company },
        ...steps.map(({ key, title, hint, href, icon: Icon }) => ({
          key,
          name: STEP_NAME[key],
          icon: Icon,
          body: (
            <SetupStep
              sign={<Icon strokeWidth={1.8} />}
              title={title}
              note={hint}
              go={key === "team" ? "Add them" : "Open"}
              href={href}
              feature={`home_start_${key}`}
            />
          ),
        })),
        {
          key: "sample",
          name: "Sample",
          icon: AudioLines,
          body: sample ? (
            <SetupStep
              sign={<AudioLines strokeWidth={1.8} />}
              title="See a call report"
              note="A sample, with made-up people"
              go="See it"
              href={SAMPLE_REPORT_HREF}
              feature="home_v2_sample"
            />
          ) : null,
        },
      ]}
    />
  );
}

/** What the open step's own button says. */
const START_GO: Record<StartStep["key"], string> = {
  phone: "Set it up",
  leads: "Add your first lead",
  call: "Open your leads",
  team: "Add them",
};

export function SetupStart({
  desk,
  manager,
  sample = SAMPLE_REPORT_READY,
}: {
  desk: StartDesk;
  manager: boolean;
  /** Whether to offer the sample report (the fixture shows it for review). */
  sample?: boolean;
}) {
  const phone = usePhoneLogging();
  const steps = startSteps(desk, phone, manager, useIPhoneApp());
  // Your face is a step too, the last one (22 Dec 2026: its sheet covered this
  // list before anyone had read it).
  const face = useFaceAsk();
  const [now, ...rest] = steps.filter((step) => !step.done);
  const total = steps.length + (face.has === null ? 0 : 1);
  const done = steps.filter((step) => step.done).length + (face.has ? 1 : 0);
  return (
    <div className={styles.start}>
      <section className={styles.steps} aria-labelledby="start-title">
        <header className={styles.startHead}>
          <h2 id="start-title">Let&apos;s get you calling</h2>
          <StartRing done={done} total={total} />
        </header>
        {/* The first one still open, large, with the one thing to press; the
            rest wait under it, and what is done is only in the ring. */}
        {now ? (
          <SetupStep
            sign={<now.icon strokeWidth={1.8} />}
            title={now.title}
            note={now.hint}
            go={START_GO[now.key]}
            href={now.key === "leads" ? "/leads#add=lead" : now.href}
            feature={`home_start_${now.key}`}
          />
        ) : null}
        <ol>
          {rest.map((step) => {
            const Icon = step.icon;
            return (
              <li key={step.key}>
                <Link
                  data-sx-feature="home_v2_done"
                  className={styles.step}
                  href={step.href}
                  prefetch={false}
                  title={step.hint}
                  aria-description={step.hint}
                >
                  <span className={styles.stepIcon} aria-hidden="true">
                    <Icon size={18} />
                  </span>
                  <span className={styles.words}>
                    <strong>{step.title}</strong>
                  </span>
                  <ChevronRight size={18} aria-hidden="true" />
                </Link>
              </li>
            );
          })}
          {face.has === false ? (
            <li>
              <button
                data-sx-feature="home_v2_choose_face"
                type="button"
                className={styles.step}
                aria-haspopup="dialog"
                onClick={face.choose}
              >
                <span className={styles.stepIcon} aria-hidden="true">
                  <SmilePlus size={18} />
                </span>
                <span className={styles.words}>
                  <strong>Choose your face</strong>
                </span>
                <ChevronRight size={18} aria-hidden="true" />
              </button>
            </li>
          ) : null}
        </ol>
        {face.sheet}
      </section>
      {sample ? (
        <Link
          data-sx-feature="home_v2_sample"
          className={styles.sample}
          href={SAMPLE_REPORT_HREF}
          prefetch={false}
          data-sx-action="report_open"
        >
          <span className={styles.sampleArt} aria-hidden="true">
            <AudioLines size={26} />
          </span>
          <span className={styles.words}>
            <small>Sample</small>
            <strong>See a call report</strong>
          </span>
          <ChevronRight size={18} aria-hidden="true" />
        </Link>
      ) : null}
    </div>
  );
}
