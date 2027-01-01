"use client";

/**
 * Notifications, one place (competitor teardown 26, 1 Nov 2026; Privyr's
 * per-type alerts and test button, HubSpot's per-type switches): what reaches
 * this person's phone and when. New enquiry, Follow-up due (at the time, 15
 * minutes or an hour before), Missed follow-up, Payments, and for owners and admins Team
 * alerts and the Daily summary. Quiet hours follow the team's working hours.
 * "Send me a test notification" proves the phone hears.
 */

import { controlChoiceValue } from "../ui/kit";
import { BellRing } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import {
  readOwnerAlerts,
  saveOwnerAlerts,
  summaryWhen,
  type OwnerAlerts,
} from "../dashboard/owner-alerts-client";
import { inPhoneApp } from "../leads/native-phone";
import { notify } from "../notice-center";
import { turnOnIPhoneAlerts } from "../shell/push-keeper";
import {
  NotifyError,
  noPhoneWords,
  ALERTS_PHONE_ON,
  readNotify,
  saveNotify,
  testNotify,
  type DueLead,
  type NotifyPrefs,
} from "./notifications-client";
import { Family, Fault, Part, Say, Soft, Toggle } from "./family";
import styles from "./notification-prefs.module.css";

type Switch =
  | "new_enquiry"
  | "chats"
  | "ai_chats"
  | "follow_up_due"
  | "missed_follow_up"
  | "team_alerts"
  | "quiet"
  | "payments"
  | "hold_payments"
  | "hide_amounts";

const LEADS: { minutes: DueLead; label: string }[] = [
  { minutes: 0, label: "On time" },
  { minutes: 15, label: "15 min before" },
  { minutes: 60, label: "1 h before" },
];
const WORK_WEEK = [0, 1, 2, 3, 4, 5];

const failed = (error: unknown) =>
  notify({
    id: "notification-prefs",
    tone: "error",
    title: "That wasn’t saved",
    message:
      error instanceof NotifyError && error.status < 500
        ? error.message
        : "Check your connection and try again.",
  });

const joined = (words: string[]) =>
  words.length < 2
    ? (words[0] ?? "")
    : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;

/** What reaches this phone, said as one sentence. */
export function hears(prefs: NotifyPrefs, summary: boolean): string | null {
  const kinds = [
    prefs.new_enquiry && "new enquiries",
    (prefs.chats || prefs.ai_chats) && "chats",
    (prefs.follow_up_due || prefs.missed_follow_up) && "follow-ups",
    prefs.payments && "payments",
    prefs.manager && prefs.team_alerts && "your team",
    prefs.manager && summary && "the day's summary",
  ].filter((word): word is string => !!word);
  return kinds.length ? `You hear about ${joined(kinds)}` : null;
}

/** The page's place while it reads, each row at its own height. */
function Reading() {
  return (
    <Family>
      <div
        className={styles.ghost}
        role="status"
        aria-busy="true"
        aria-label="Reading your notifications"
      >
        <i />
        <div>
          {[0, 1, 2, 3].map((row) => (
            <span key={row} />
          ))}
        </div>
      </div>
    </Family>
  );
}

export function NotificationPrefs({
  first,
}: {
  /** Turning alerts on for this phone, while they are off: right under the
   *  sentence, before the switches. */
  first?: ReactNode;
} = {}) {
  const [prefs, setPrefs] = useState<NotifyPrefs | null>(null);
  const [owner, setOwner] = useState<OwnerAlerts | null>(null);
  // No Leads in this workspace: the panel stays away.
  const [away, setAway] = useState(false);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  // Held from the first tap: two taps before the button greys out sent two
  // tests (the test robot, 1 Nov 2026: 14836c51).
  const sending = useRef(false);
  const [lost, setLost] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    readNotify(signal).then(
      async (value) => {
        // An owner's Daily summary is read first, so the panel arrives
        // whole and never grows a row under the page (report 853).
        if (value.manager)
          await readOwnerAlerts(signal).then(setOwner, () => {
            // Without it the panel shows the rest.
          });
        if (!signal.aborted) setPrefs(value);
      },
      (reason: unknown) => {
        if (signal.aborted) return;
        // Not in a workspace with Leads: the panel stays away. Anything else
        // is the connection or the server, and says so.
        if (
          reason instanceof NotifyError &&
          [401, 403, 404].includes(reason.status)
        )
          setAway(true);
        else setLost(true);
      },
    );
    return () => controller.abort();
  }, [attempt]);
  // This phone's alerts start on this page (AlertsCard): read the phones
  // again, so "This phone isn't getting alerts yet" goes once it gets them
  // (Redmi QA on the owner's production build, 13 Nov 2026).
  useEffect(() => {
    const controller = new AbortController();
    const again = () =>
      readNotify(controller.signal).then(
        (value) => {
          if (!controller.signal.aborted)
            setPrefs((was) => (was ? { ...was, phones: value.phones } : was));
        },
        () => {
          // The phones line stays as it was.
        },
      );
    window.addEventListener(ALERTS_PHONE_ON, again);
    return () => {
      controller.abort();
      window.removeEventListener(ALERTS_PHONE_ON, again);
    };
  }, []);
  if (away) return <>{first}</>;
  if (!prefs && lost)
    return (
      <Family>
        <Fault
          act={
            <Soft
              feature="settings_notice_again"
              onClick={() => {
                setLost(false);
                setAttempt((times) => times + 1);
              }}
            >
              Try again
            </Soft>
          }
        >
          Your notifications didn&apos;t load.
        </Fault>
        {first}
      </Family>
    );
  if (!prefs) return <Reading />;

  const save = async (change: Partial<NotifyPrefs>) => {
    const next = { ...prefs, ...change };
    setBusy(true);
    try {
      setPrefs(
        await saveNotify({
          new_enquiry: next.new_enquiry,
          ...(typeof next.chats === "boolean" ? { chats: next.chats } : {}),
          ...(typeof next.ai_chats === "boolean"
            ? { ai_chats: next.ai_chats }
            : {}),
          follow_up_due: next.follow_up_due,
          missed_follow_up: next.missed_follow_up,
          team_alerts: next.team_alerts,
          due_lead_minutes: next.due_lead_minutes,
          quiet: next.quiet,
          ...(typeof next.payments === "boolean"
            ? {
                payments: next.payments,
                hold_payments: next.hold_payments,
                hide_amounts: next.hide_amounts,
              }
            : {}),
        }),
      );
    } catch (error) {
      failed(error);
    } finally {
      setBusy(false);
    }
  };
  const summary = async (on: boolean) => {
    if (!owner) return;
    setBusy(true);
    try {
      setOwner(
        await saveOwnerAlerts({
          first_call: owner.first_call,
          missed_call: owner.missed_call,
          no_follow_up: owner.no_follow_up,
          seller_idle: owner.seller_idle,
          summary_days: on ? WORK_WEEK : [],
        }),
      );
    } catch (error) {
      failed(error);
    } finally {
      setBusy(false);
    }
  };
  const test = async () => {
    if (sending.current) return;
    sending.current = true;
    setTesting(true);
    try {
      // The iPhone asks here too: the card on Leads may have been put away.
      if (prefs.phones === 0 && (await turnOnIPhoneAlerts()) === "off") {
        notify({
          id: "notification-test",
          tone: "info",
          title: "No phone yet",
          message: noPhoneWords(true),
        });
        return;
      }
      const sent = await testNotify();
      notify(
        !sent.ready
          ? {
              id: "notification-test",
              tone: "info",
              title: "Phone alerts aren’t set up here yet",
            }
          : sent.phones === 0
            ? {
                id: "notification-test",
                tone: "info",
                title: "No phone yet",
                message: noPhoneWords(inPhoneApp()),
              }
            : {
                id: "notification-test",
                tone: "success",
                title:
                  sent.sent > 1
                    ? `Sent to your ${sent.sent} phones`
                    : "Sent to your phone",
              },
      );
    } catch (error) {
      failed(error);
    } finally {
      sending.current = false;
      setTesting(false);
    }
  };
  const flip = (key: Switch, title: string, text?: string) => (
    <Toggle
      feature="settings_notice_toggle"
      title={title}
      text={text}
      on={prefs[key] === true}
      disabled={busy}
      onChange={(next) => void save({ [key]: next })}
    />
  );
  const daily = !!owner && owner.summary_days.length > 0;
  const heard = hears(prefs, daily);

  const whenChips = (
    <span className={styles.chips} role="radiogroup" aria-label="When">
      {LEADS.map((lead) => (
        <button
          data-sx-feature="settings_notice_advance_select"
          data-sx-value={controlChoiceValue(
            {
              "0": "minutes_0",
              "15": "minutes_15",
              "60": "minutes_60",
            },
            String(lead.minutes),
          )}
          data-sx-kind="change"
          key={lead.minutes}
          type="button"
          role="radio"
          aria-checked={prefs.due_lead_minutes === lead.minutes}
          className={styles.chip}
          disabled={busy}
          onClick={() => void save({ due_lead_minutes: lead.minutes })}
        >
          {lead.label}
        </button>
      ))}
    </span>
  );

  return (
    <Family>
      <Say
        whole="follow-ups"
        tone={prefs.phones === 0 ? "action" : undefined}
        sub={
          prefs.phones === 0
            ? noPhoneWords(inPhoneApp())
            : !heard
              ? "Turn on what you want to hear"
              : !prefs.quiet
                ? "At any hour"
                : prefs.working_hours
                  ? `Only ${prefs.working_hours}${
                      prefs.payments && prefs.hold_payments === false
                        ? ". Payments at any hour"
                        : ""
                    }`
                  : "At any hour: your team has no working hours yet"
        }
      >
        {heard ?? "Your phone stays silent"}
      </Say>
      {first}
      <Part title="Your leads">
        {flip("new_enquiry", "New enquiry", "The moment it is given to you")}
        {typeof prefs.chats === "boolean"
          ? flip("chats", "Chats", "Only when a person has to answer")
          : null}
        {typeof prefs.ai_chats === "boolean"
          ? flip(
              "ai_chats",
              "When AI answers someone",
              "First answer and set times",
            )
          : null}
        <div>
          {flip("follow_up_due", "Follow-up due")}
          {prefs.follow_up_due ? whenChips : null}
        </div>
        {flip("missed_follow_up", "Missed follow-up", "At 12, 2, 4 and 6 pm")}
      </Part>
      {typeof prefs.payments === "boolean" ? (
        <Part title="Money">
          {flip("payments", "Payments", "When somebody pays or a lead is won")}
          {prefs.payments
            ? flip(
                "hide_amounts",
                "Hide amounts",
                "Your lock screen still shows the name",
              )
            : null}
        </Part>
      ) : null}
      {prefs.manager ? (
        <Part title="Your team">
          {flip("team_alerts", "Team alerts", "As they happen")}
          {owner ? (
            <Toggle
              feature="settings_notice_daily_summary"
              title="Daily summary"
              text={daily ? summaryWhen(owner.summary_days) : undefined}
              on={daily}
              disabled={busy}
              onChange={(next) => void summary(next)}
            />
          ) : null}
        </Part>
      ) : null}
      <Part title="Your quiet time">
        {flip(
          "quiet",
          "Quiet after work",
          "Follow-ups you set yourself still reach you",
        )}
        {prefs.quiet && prefs.payments
          ? flip(
              "hold_payments",
              "Hold payments too",
              "One alert when work starts",
            )
          : null}
      </Part>
      <Soft
        feature="settings_notice_send_test"
        icon={<BellRing aria-hidden="true" />}
        disabled={testing}
        onClick={() => void test()}
      >
        {testing ? "Sending…" : "Send me a test notification"}
      </Soft>
    </Family>
  );
}
