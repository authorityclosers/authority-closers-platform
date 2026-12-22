"use client";

/**
 * "Taking new leads" (UX study item 8, 18 Oct): a seller's own switch, like
 * Privyr's duty status and TeleCRM's On leave. While it is off the lead rules
 * give them nothing new and their open leads stay with them. It is the same
 * flag a manager sets on Team ("Takes leads").
 *
 * On the kit's StateSwitch (owner, 23 Oct 2026: "the user must feel the
 * importance of that, and a popup"): the state is said in words, turning it
 * off asks first, and the chip on Leads opens the switch in a sheet instead of
 * flipping on a tap. Outside the team's work hours (with the pause on) new
 * leads wait for everyone: the switch says so and until when, and an owner or
 * admin can hand leads out after hours from here.
 */

import { UserRoundCheck, UserRoundX } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";

import { StateSwitch, type SwitchHold } from "../ui/state-switch";
import styles from "./taking-switch.module.css";
import {
  readTeam,
  saveWorkHours,
  setTaking,
  when,
  type Team,
} from "./leads-client";

const LEAVE_WORDS = {
  en: {
    title: "On leave: new leads go to teammates until you return.",
    reason:
      "Your saved Taking new leads setting applies again when you return. Your open leads stay with you.",
    chip: "On leave",
  },
  hi: {
    title: "छुट्टी पर हैं: आपके लौटने तक नए लीड साथियों को मिलेंगे।",
    reason:
      "वापस आने पर नए लीड लेने की आपकी सहेजी हुई सेटिंग फिर लागू होगी। आपके मौजूदा लीड आपके पास रहेंगे।",
    chip: "छुट्टी पर",
  },
  mr: {
    title: "रजेवर आहात: तुम्ही परत येईपर्यंत नवीन लीड सहकाऱ्यांकडे जातील.",
    reason:
      "परत आल्यावर नवीन लीड घेण्याची तुमची जतन केलेली सेटिंग पुन्हा लागू होईल. तुमचे सध्याचे लीड तुमच्याकडेच राहतील.",
    chip: "रजेवर",
  },
};
const language = () =>
  document.documentElement.lang.toLowerCase().split("-")[0];
const watchLanguage = (changed: () => void) => {
  const observer = new MutationObserver(changed);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["lang"],
  });
  return () => observer.disconnect();
};

export function TakingSwitch({
  initial,
  place,
  onChanged,
  pausedUntil = null,
  words = "short",
  onLeave = false,
}: {
  initial: boolean;
  place: "header" | "row" | "chip";
  onChanged?: () => void;
  /** Outside the team's work hours, new leads wait until this time. */
  pausedUntil?: string | null;
  /** "full": the chip names the switch and its state at every width
   *  ("Taking new leads · On"), as on Home (phone personas, 1 Nov 2026). */
  words?: "short" | "full";
  /** Effective current leave, independent of the saved Taking preference. */
  onLeave?: boolean;
}) {
  const lang = useSyncExternalStore(watchLanguage, language, () => "en");
  const leaveWords = LEAVE_WORDS[lang === "hi" || lang === "mr" ? lang : "en"];
  const [on, setOn] = useState(initial);
  const [saved, setSaved] = useState(0);
  const [until, setUntil] = useState(pausedUntil);
  // While paused, owners and admins can read the work hours and lift the
  // pause; a seller's read is refused and the row says who sets them.
  const [team, setTeam] = useState<Team | null>(null);
  useEffect(() => {
    if (!until || onLeave) return;
    const controller = new AbortController();
    readTeam(controller.signal)
      .then(setTeam)
      .catch(() => setTeam(null));
    return () => controller.abort();
  }, [until, onLeave]);

  const change = async (next: boolean) => {
    setOn(next);
    try {
      const me = await setTaking(next);
      setOn(me.taking_leads ?? next);
      setUntil(me.paused_until ?? null);
      // A successful choice is finished; close its status/confirmation sheet.
      setSaved((value) => value + 1);
      onChanged?.();
    } catch (reason) {
      setOn(!next);
      throw reason;
    }
  };

  const hours = team?.settings.work_hours ?? null;
  const workHoursHold: SwitchHold | null = until
    ? {
        title: "Paused for work hours",
        reason: `Outside work hours${
          hours ? ` (${hours.start} to ${hours.end})` : ""
        }. New leads wait until ${when(until)}, then come to you.`,
        chip: "Paused, after hours",
        override:
          team && hours?.pause_leads
            ? {
                label: "Hand out leads after hours",
                note: "For the whole team, until you turn the pause back on.",
                confirm: {
                  title: "Hand out new leads after hours?",
                  points: [
                    "New leads go out at any hour to sellers who are taking leads.",
                    "This turns off the work-hours pause for the whole team.",
                    "Turn it back on in Settings, Who gets new leads, Work hours.",
                  ],
                  confirm: "Hand out leads now",
                  keep: "Keep the pause",
                },
                run: async () => {
                  const saved = await saveWorkHours(team.settings.revision, {
                    days: hours.days,
                    start: hours.start,
                    end: hours.end,
                    pause_leads: false,
                  });
                  setTeam(saved);
                  setUntil(null);
                  onChanged?.();
                },
              }
            : undefined,
        who: team ? undefined : "Your owner or admin sets the work hours.",
      }
    : null;

  const hold = onLeave ? leaveWords : workHoursHold;

  const control = (
    <StateSwitch
      key={place === "chip" ? saved : "row"}
      icon={on ? <UserRoundCheck size={20} /> : <UserRoundX size={20} />}
      label="Taking new leads"
      meaning="While this is on, the lead rules can give you new leads. Your open leads stay with you either way."
      onText="You're receiving new leads"
      offText={
        onLeave
          ? leaveWords.title
          : "Paused: new leads go to others. Your open leads stay with you."
      }
      chipOn={words === "full" ? "Taking new leads · On" : "Taking leads"}
      chipOff={words === "full" ? "Taking new leads · Off" : "Not taking leads"}
      on={on}
      hold={hold}
      confirmOff={{
        title: "Stop taking new leads?",
        points: [
          "New ad and website leads go to others until you turn this back on.",
          "Your open leads and follow-ups stay with you.",
          "Turn it back on any time, from Leads or Settings, Selling.",
        ],
        confirm: "Stop taking leads",
        keep: "Keep taking leads",
      }}
      onChange={change}
      place={place === "chip" ? "chip" : "row"}
    />
  );
  if (place !== "chip") return control;
  return (
    <span className={styles.chip} data-on={on} data-words={words}>
      <span className={styles.mark} aria-hidden="true">
        {on ? <UserRoundCheck size={20} /> : <UserRoundX size={20} />}
      </span>
      {control}
    </span>
  );
}
