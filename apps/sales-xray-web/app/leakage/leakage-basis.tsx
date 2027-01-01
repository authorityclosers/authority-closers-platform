"use client";

/**
 * "How we work this out": what the report's amounts stand on, in the order an
 * owner asks: which leads, how long each had to buy, how they ended, what is
 * late and in which hours, what one sale is worth, what is left out, and how
 * many calls were heard. Every figure is the server's own (`report.basis`);
 * people who may change the rules get Change.
 */

import {
  AlarmClock,
  AudioLines,
  CalendarRange,
  FilterX,
  Hourglass,
  IndianRupee,
  ListChecks,
  type LucideIcon,
} from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";

import { inr } from "../dashboard/revenue-client";
import { clock, dayWords } from "../organisation/setup/work-hours-card";
import { STEP_KEY } from "../shell/step-back";
import { Button } from "../ui/kit";
import { late } from "../ui/late";
import { Sheet } from "../ui/sheet";
import styles from "./leakage-basis.module.css";
import type { LeakageBasis, LeakageReport } from "./leakage-types";
import { dateOf, rupeesInFull } from "./reason-words";

const LeakageSettingsSheet = late(() =>
  import("./leakage-settings").then((module) => module.LeakageSettingsSheet),
);

const WHOLE = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });

const count = (value: number) => WHOLE.format(value);
const leads = (value: number) =>
  `${count(value)} ${value === 1 ? "lead" : "leads"}`;

/** "45 min", "2 h", "1 h 30 min". */
export function minutesWords(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (!hours) return `${rest} min`;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

export type BasisFact = {
  key: string;
  Icon: LucideIcon;
  title: string;
  notes: string[];
};

/** The facts in plain words; a fact the company does not have is left out. */
export function basisFacts(basis: LeakageBasis): BasisFact[] {
  const { hours } = basis;
  const [start, end] = [dateOf(basis.start), dateOf(basis.end)];
  const facts: BasisFact[] = [
    {
      key: "leads",
      Icon: CalendarRange,
      title: basis.leads ? leads(basis.leads) : "No leads old enough yet",
      notes: basis.leads
        ? [
            `${start && end ? `They came between ${start} and ${end}. ` : ""}Newer ones still have time to buy.`,
            ...(basis.cut ? ["You have more: the newest are counted."] : []),
          ]
        : [`A lead counts ${basis.outcome_days} days after it came.`],
    },
    {
      key: "time",
      Icon: Hourglass,
      title: `${basis.outcome_days} days to buy`,
      notes: ["Every lead gets the same time before it is judged."],
    },
  ];
  if (basis.leads)
    facts.push({
      key: "results",
      Icon: ListChecks,
      title: `${count(basis.have)} have a result`,
      notes:
        basis.have < basis.need
          ? [`₹ can show from ${count(basis.need)} results.`]
          : [],
    });
  facts.push(
    {
      key: "late",
      Icon: AlarmClock,
      title: `First call within ${minutesWords(basis.first_call_minutes)}`,
      notes: [
        ...(hours.start && hours.end
          ? [
              `${hours.set ? "Only work hours count" : "Work hours aren't set, so we use"}: ${dayWords(hours.days)}, ${clock(hours.start)} to ${clock(hours.end)}.`,
            ]
          : []),
        ...(basis.first_call_set
          ? []
          : ["That is our usual: you have not set your own time."]),
        `A promised call may be ${minutesWords(basis.grace_minutes)} late. ${basis.quiet_days} days without contact is quiet.`,
      ],
    },
    {
      key: "value",
      Icon: IndianRupee,
      title:
        basis.value === null
          ? "No value for one sale yet"
          : `${inr(basis.value)} a sale`,
      notes:
        basis.value_from === "own"
          ? [
              basis.value_low && basis.value_high
                ? `The middle of your last ${count(basis.value_deals)} sales, ${rupeesInFull(basis.value_low)} to ${rupeesInFull(basis.value_high)}.`
                : `The average of your last ${count(basis.value_deals)} sales.`,
              "A course with 5 or more uses its own price. Where it isn't clear which sale was lost, the lower price counts.",
            ]
          : [
              basis.value_from === "typical"
                ? basis.value_earned
                  ? "The amount you set: what you earn on one sale."
                  : basis.value_stays
                    ? "The amount you set for one sale."
                    : "The amount you set, until 5 sales have one."
                : "It shows once 5 sales have an amount, or you set it.",
            ],
    },
  );
  const out = [
    ...(basis.not_leads
      ? [`${leads(basis.not_leads)} that were not real, like wrong numbers.`]
      : []),
    ...(basis.from_file
      ? [
          `${leads(basis.from_file)} from a file, only for how fast the first call came.`,
        ]
      : []),
  ];
  if (out.length)
    facts.push({
      key: "left_out",
      Icon: FilterX,
      title: "Left out",
      notes: out,
    });
  if (basis.calls)
    facts.push({
      key: "calls",
      Icon: AudioLines,
      title: `${count(basis.calls_heard)} of ${count(basis.calls)} calls heard`,
      notes: ["What was said on a call comes from these."],
    });
  return facts;
}

/** The address that opened this sheet (Home's card: ?basis=1&change=1) says so
 *  once: a later Back to the page shows the page, not the sheet again. */
function forgetOpening() {
  const here = new URL(window.location.href);
  const { searchParams } = here;
  if (!searchParams.has("basis") && !searchParams.has("change")) return;
  searchParams.delete("basis");
  searchParams.delete("change");
  window.history.replaceState(
    { [STEP_KEY]: window.history.state?.[STEP_KEY] },
    "",
    `${here.pathname}${here.search}`,
  );
}

export function BasisSheet({
  report,
  open,
  onClose,
}: {
  report: LeakageReport;
  open: boolean;
  onClose: () => void;
}) {
  const asked = useSearchParams()?.get("change") === "1";
  // Null until it is asked for once: the settings' code waits for that.
  const [changing, setChanging] = useState<boolean | null>(asked || null);
  useEffect(() => {
    if (open) forgetOpening();
  }, [open]);
  const { basis } = report;
  return (
    <>
      <Sheet
        data-sx-feature="leakage_basis_sheet"
        open={open}
        onClose={onClose}
        title="How we work this out"
        description="Only your own leads, compared."
        footer={
          report.can_manage ? (
            <Button
              className={styles.change}
              data-sx-feature="leakage_basis_change"
              onClick={() => setChanging(true)}
            >
              Change
            </Button>
          ) : undefined
        }
      >
        <ul className={styles.facts}>
          {basisFacts(basis).map(({ key, Icon, title, notes }) => (
            <li key={key} className={styles.fact} data-fact={key}>
              <span className={styles.icon} aria-hidden="true">
                <Icon size={20} strokeWidth={2} />
              </span>
              <strong>{title}</strong>
              {key === "results" ? (
                <dl className={styles.results}>
                  <div data-result="paid">
                    <dt>Bought</dt>
                    <dd>{count(basis.paid)}</dd>
                  </div>
                  <div data-result="not_paid">
                    <dt>Didn&apos;t buy</dt>
                    <dd>{count(basis.not_paid)}</dd>
                  </div>
                  <div data-result="open">
                    <dt>Still open</dt>
                    <dd>{count(basis.no_result)}</dd>
                  </div>
                </dl>
              ) : null}
              {notes.map((note) => (
                <p key={note}>{note}</p>
              ))}
            </li>
          ))}
        </ul>
      </Sheet>
      {report.can_manage && changing !== null ? (
        <LeakageSettingsSheet
          open={changing}
          onClose={() => setChanging(false)}
          basis={basis}
        />
      ) : null}
    </>
  );
}
