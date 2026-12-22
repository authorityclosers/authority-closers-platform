/**
 * One small drawn icon per reason of the revenue leakage report, in the app's
 * own icon language: a 24 px grid, one line weight, round ends, no fill. Each
 * says what went wrong, not only its topic: a phone with nobody on the line, a
 * clock past its time, a chair with no one in it.
 */
import type { ReactNode } from "react";

/** The handset every calling icon shares. */
const HANDSET = (
  <path d="M8.6 5.2 7.3 3.7a1.6 1.6 0 0 0-2.3-.1L3.8 4.8c-.7.7-.9 1.7-.6 2.6a17 17 0 0 0 9.9 11.4c.9.4 2 .1 2.6-.6l1.2-1.2a1.6 1.6 0 0 0-.1-2.3l-1.9-1.5a1.6 1.6 0 0 0-1.9-.1l-1 .7a11 11 0 0 1-3.9-4.4l.6-1.1a1.6 1.6 0 0 0-.1-1.9Z" />
);
/** What a buyer says. */
const BUBBLE = (
  <path d="M20.5 11.4a7.6 7.6 0 0 1-7.8 7.4 8.6 8.6 0 0 1-2.9-.5L5 20l1.2-3.7a7 7 0 0 1-1.6-4.9A7.6 7.6 0 0 1 12.6 4a7.7 7.7 0 0 1 7.9 7.4Z" />
);
const RUPEE = (
  <path d="M9.6 8.2h5.6M9.6 10.8h5.6M9.6 8.2h1.3a2.6 2.6 0 0 1 0 5.2H9.8l3.9 3.4" />
);

const DRAWN: Record<string, ReactNode> = {
  // Somebody asked, and beside them is an empty place.
  unassigned: (
    <>
      <circle cx="8.5" cy="8" r="3.4" />
      <path d="M2.5 19.5a6 6 0 0 1 12 0" />
      <path d="M17.4 5.2a2.6 2.6 0 0 1 2.9 2.5c0 1.8-2.6 2.1-2.6 4M17.7 15.3v.1" />
    </>
  ),
  // A phone that stays down.
  never_called: (
    <>
      {HANDSET}
      <path d="m16 4 4.5 4.5M20.5 4 16 8.5" />
    </>
  ),
  // The first call, after its time.
  late_first_call: (
    <>
      {HANDSET}
      <circle cx="17.6" cy="6.6" r="4.2" />
      <path d="M17.6 4.6v2l1.3.9" />
    </>
  ),
  // The day that was promised went by.
  missed_promise: (
    <>
      <path d="M7.5 3v3.2M16.5 3v3.2M3.8 9.6h16.4" />
      <path d="M20.2 12V7.2a2.4 2.4 0 0 0-2.4-2.4H6.2a2.4 2.4 0 0 0-2.4 2.4v10.4A2.4 2.4 0 0 0 6.2 20h6" />
      <path d="m16 15.8 4.6 4.6M20.6 15.8 16 20.4" />
    </>
  ),
  // The way ends after one step.
  no_next_step: (
    <>
      <circle cx="5" cy="12" r="2.2" />
      <path d="M7.4 12h4.2M14.2 12h.1M17 12h.1" />
      <path d="M20.6 6.5v11" />
    </>
  ),
  // Asleep.
  gone_quiet: (
    <>
      <path d="M19.6 14.6A8.2 8.2 0 1 1 10 4.4a6.6 6.6 0 0 0 9.6 10.2Z" />
      <path d="M15.2 4.2h4l-4 4.6h4" />
    </>
  ),
  // Fewer tries than planned: one rung after another, the last ones missing.
  routine_incomplete: (
    <>
      <path d="M4.5 19.5v-4M9.5 19.5V12" />
      <path d="M14.5 19.5v-.1M14.5 15.8v-.1M14.5 12.2v-.1M14.5 8.6v-.1M19.5 19.5v-.1M19.5 15.8v-.1M19.5 12.2v-.1M19.5 8.6v-.1M19.5 5v-.1" />
    </>
  ),
  // The door shut too soon.
  rejected_early: (
    <>
      <path d="M6 20V5.4A1.9 1.9 0 0 1 7.9 3.5h8.2A1.9 1.9 0 0 1 18 5.4V20M3.5 20h17" />
      <path d="M14.4 11.6v1.4" />
      <path d="M10.2 9.2v6" />
    </>
  ),
  // One amount, wished for in parts.
  payment_options: (
    <>
      <path d="M12 3.6a8.4 8.4 0 1 0 8.4 8.4H12Z" />
      <path d="M15.4 3.9a8.4 8.4 0 0 1 4.7 4.7h-4.7Z" />
    </>
  ),
  // A price tag.
  pricing: (
    <>
      <path d="M12.9 3.6h5.7a1.8 1.8 0 0 1 1.8 1.8v5.7a2 2 0 0 1-.6 1.4l-7.3 7.3a2 2 0 0 1-2.8 0l-5.5-5.5a2 2 0 0 1 0-2.8l7.3-7.3a2 2 0 0 1 1.4-.6Z" />
      <path d="M16.3 7.7v.1" />
    </>
  ),
  // Two pieces that don't meet.
  course_fit: (
    <>
      <path d="M10 4.5H6.4a2.4 2.4 0 0 0-2.4 2.4v10.2a2.4 2.4 0 0 0 2.4 2.4H10v-4.9a2.6 2.6 0 0 1 0-5.2Z" />
      <path d="M14.5 4.5h3.1A2.4 2.4 0 0 1 20 6.9v10.2a2.4 2.4 0 0 1-2.4 2.4h-3.1Z" />
    </>
  ),
  // Went the other way.
  weak_offer: (
    <>
      <path d="M12 20.5V14c0-2.6-1.9-3.9-4-4.4L4.6 8.8" />
      <path d="M12 14c0-3.4 2-6 7-7" />
      <path d="M15.8 4.4 19.4 7l-2.5 3.7" />
    </>
  ),
  // A badge still to be earned.
  proof: (
    <>
      <circle cx="12" cy="9.6" r="6" />
      <path d="m8.4 14.6-1.3 6 4.9-2.6 4.9 2.6-1.3-6" />
      <path d="M10.4 8.4a1.7 1.7 0 1 1 2.4 1.6c-.6.3-.8.6-.8 1.1M12 12.9v.1" />
    </>
  ),
  timing: (
    <>
      <path d="M7 3.5h10M7 20.5h10" />
      <path d="M8 3.5v3.3c0 2.2 4 3.4 4 5.2s-4 3-4 5.2v3.3M16 3.5v3.3c0 2.2-4 3.4-4 5.2s4 3 4 5.2v3.3" />
    </>
  ),
  // A lead that isn't one: a face behind a filter.
  lead_quality: (
    <>
      <path d="M4 4.5h16l-6.2 7.4v5.6l-3.6 2v-7.6Z" />
      <path d="M17.4 15.6l3.2 3.2M20.6 15.6l-3.2 3.2" />
    </>
  ),
  // Two prices for one thing.
  mixed_information: (
    <>
      <path d="M8 4v10.4a2.6 2.6 0 1 1-2.6-2.6H8M8 6.6h4" />
      <path d="M12.4 19.6 20 12M13.6 13.4v.1M18.8 18.2v.1" />
    </>
  ),
  // A question nobody answered.
  missing_information: (
    <>
      {BUBBLE}
      <path d="M10.4 9.6a2.2 2.2 0 1 1 3.2 2c-.8.4-1.1.9-1.1 1.5M12.5 15.3v.1" />
    </>
  ),
  objection_price: (
    <>
      {BUBBLE}
      <g transform="translate(.2 -1.1)">{RUPEE}</g>
    </>
  ),
  objection_think: (
    <>
      {BUBBLE}
      <path d="M9 11.5v.1M12.6 11.5v.1M16.2 11.5v.1" />
    </>
  ),
  objection_details: (
    <>
      {BUBBLE}
      <path d="M9.2 9.7h6.6M9.2 13.2h4.2" />
    </>
  ),
  objection_family: (
    <>
      {BUBBLE}
      <path d="m8.9 11.6 3.7-3 3.7 3M10 11v3.6h5.2V11" />
    </>
  ),
  objection_budget: (
    <>
      {BUBBLE}
      <path d="M12.6 8.2v6.6M9.3 11.5h6.6" />
      <path d="M12.6 8.2a3.3 3.3 0 1 0 0 6.6 3.3 3.3 0 0 0 0-6.6Z" />
    </>
  ),
  objection_compare: (
    <>
      {BUBBLE}
      <path d="M9.4 10h6.2M13.9 8.3l1.7 1.7-1.7 1.7M15.8 13.6H9.6" />
    </>
  ),
  objection_trust: (
    <>
      {BUBBLE}
      <path d="m9.7 11.5 2 2 3.8-3.9" />
    </>
  ),
  objection_time: (
    <>
      {BUBBLE}
      <path d="M12.5 8.4v3.3l2.2 1.4" />
    </>
  ),
  objection_fit: (
    <>
      {BUBBLE}
      <path d="M10.4 9.6a2.2 2.2 0 1 1 3.2 2c-.8.4-1.1.9-1.1 1.5M12.5 15.3v.1" />
    </>
  ),
};

/** What a call was like: a voice, by the part of the call it belongs to. */
const VOICE = <path d="M4 10v4M8 7v10M12 4.5v15M16 8.5v7M20 10.5v3" />;
const SKILLS: Record<string, ReactNode> = {
  // Starting and planning the call.
  skill_01: (
    <>
      <path d="M4 12h4l2.4-6.5L14 18.5l2.2-6.5H20" />
    </>
  ),
  skill_02: (
    <>
      <path d="M5 6.5h.1M5 12h.1M5 17.5h.1M9.2 6.5H19M9.2 12H19M9.2 17.5h5.6" />
    </>
  ),
  skill_03: VOICE,
  // An ear.
  skill_04: (
    <>
      <path d="M7 9.2a5.2 5.2 0 1 1 10.4 0c0 3.2-2.7 4-3.4 6.4-.5 1.8-1 4-3.4 4a3 3 0 0 1-3-2.6" />
      <path d="M10 9.4a2.3 2.3 0 1 1 3.7 1.9c-.9.7-1.5 1.1-1.5 2.2" />
    </>
  ),
  // A question.
  skill_05: (
    <>
      <circle cx="12" cy="12" r="8.4" />
      <path d="M9.8 9.7a2.3 2.3 0 1 1 3.4 2c-.8.5-1.2.9-1.2 1.7M12 16.2v.1" />
    </>
  ),
  // Two links joined.
  skill_06: (
    <>
      <path d="M12 19.6S4 15.2 4 9.6A4.1 4.1 0 0 1 12 8a4.1 4.1 0 0 1 8 1.6c0 5.6-8 10-8 10Z" />
    </>
  ),
  skill_07: (
    <>
      <path d="M8.6 4h6.8L13.6 8l2.2 9L12 20.5 8.2 17l2.2-9Z" />
    </>
  ),
  skill_08: (
    <>
      <circle cx="9" cy="8.4" r="3.2" />
      <path d="M3.2 19a5.8 5.8 0 0 1 11.6 0" />
      <path d="m15.6 10.8 2 2 3.4-3.6" />
    </>
  ),
  skill_09: (
    <>
      <circle cx="12" cy="12" r="8.4" />
      <circle cx="12" cy="12" r="4" />
      <path d="M12 12v.1" />
    </>
  ),
  skill_10: (
    <>
      <circle cx="11" cy="11" r="6.6" />
      <path d="m16 16 4.4 4.4M8.4 11h5.2" />
    </>
  ),
  skill_11: (
    <>
      <path d="M4 18.5 9.4 12l3.6 3.2 6.6-8.4" />
      <path d="M15.2 6.4h4.6V11" />
    </>
  ),
  skill_12: (
    <>
      <path d="M12 20.5v-7M12 13.5 6.4 8M12 13.5 17.6 8" />
      <path d="M6 11.6V7.4h4.2M18 11.6V7.4h-4.2" />
    </>
  ),
  skill_13: (
    <>
      <path d="M12.9 7.6 15 5.5a3.9 3.9 0 0 1 5.5 5.5l-3 3a3.9 3.9 0 0 1-5.5 0" />
      <path d="M11.1 16.4 9 18.5A3.9 3.9 0 0 1 3.5 13l3-3a3.9 3.9 0 0 1 5.5 0" />
    </>
  ),
  // A light that goes on.
  skill_14: (
    <>
      <path d="M9.4 17.2h5.2M10.2 20.4h3.6" />
      <path d="M8.8 14.4a5.8 5.8 0 1 1 6.4 0c-.5.4-.7.9-.7 1.4h-5c0-.5-.2-1-.7-1.4Z" />
    </>
  ),
  skill_15: (
    <>
      <circle cx="12" cy="12" r="8.4" />
      <g transform="translate(-.3 -.5)">{RUPEE}</g>
    </>
  ),
  // A shield.
  skill_16: (
    <>
      <path d="M12 3.6 5.2 6.2v5.2c0 4.4 2.9 7.4 6.8 9 3.9-1.6 6.8-4.6 6.8-9V6.2Z" />
      <path d="m9.2 11.8 2 2 3.8-4" />
    </>
  ),
  // A pen on the line: asking for the yes.
  skill_17: (
    <>
      <path d="M4 20.2h16" />
      <path d="m6.4 16.4.8-3.6L16 4a2 2 0 0 1 2.8 2.8L10 15.6Z" />
    </>
  ),
  skill_18: (
    <>
      <path d="M5.5 20.5v-16M5.5 5.2c4.4-2.6 7.6 2.4 13 0v8.4c-5.4 2.4-8.6-2.6-13 0" />
    </>
  ),
};

export function LeakIcon({
  name,
  size = 22,
}: {
  /** A reason's key, a skill's, "objection_<key>" or a "Right now" key. */
  name: string;
  size?: number;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {DRAWN[name] ?? SKILLS[name] ?? VOICE}
    </svg>
  );
}
