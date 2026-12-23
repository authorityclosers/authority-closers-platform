"use client";

/**
 * The report's filters as small pills: which leads (the time they came in),
 * whose, and behind one button their course, their source and dates of one's
 * own. A tap applies at once; the address keeps it.
 */
import {
  CalendarDays,
  Check,
  SlidersHorizontal,
  UsersRound,
} from "lucide-react";
import { useState } from "react";

import { indiaToday } from "../dashboard/home-day";
import { displayName } from "../display-name";
import { tick } from "../ui/haptics";
import { Avatar, Button } from "../ui/kit";
import { Picker } from "../ui/picker";
import { Sheet } from "../ui/sheet";
import { wholeNumber, type LeakageFilterValues } from "./leakage-client";
import styles from "./leakage-page-filters.module.css";
import type {
  LeakageChoice,
  LeakagePeriodKey,
  LeakageReport,
} from "./leakage-types";
import { dateOf } from "./reason-words";

const PERIODS: { key: LeakagePeriodKey; label: string }[] = [
  { key: "quarter", label: "3 months" },
  { key: "month", label: "This month" },
  { key: "week", label: "This week" },
  { key: "custom", label: "Your own dates" },
];

const range = (start: string, end: string) =>
  `${dateOf(start)} – ${dateOf(end)}`;

function Choices({
  name,
  value,
  all,
  choices,
  feature,
  onChange,
}: {
  name: string;
  value: string | null;
  /** The first row, which takes the filter off. */
  all: string;
  choices: readonly LeakageChoice[];
  feature: string;
  onChange: (key: string | null) => void;
}) {
  if (!choices.length) return null;
  return (
    <div className={styles.group} role="radiogroup" aria-label={name}>
      <h3>{name}</h3>
      {[{ key: null, label: all, leads: null }, ...choices].map((choice) => (
        <button
          key={choice.key ?? ""}
          type="button"
          role="radio"
          aria-checked={value === choice.key}
          className={styles.choice}
          data-sx-feature={feature}
          onClick={() => {
            tick();
            onChange(choice.key);
          }}
        >
          <span>{choice.label}</span>
          {choice.leads === null ? null : (
            <small>{wholeNumber(choice.leads)}</small>
          )}
          <Check size={18} strokeWidth={2.4} aria-hidden="true" />
        </button>
      ))}
    </div>
  );
}

function Dates({
  value,
  report,
  onChange,
}: {
  value: LeakageFilterValues;
  report: LeakageReport;
  onChange: (start: string, end: string) => void;
}) {
  const [start, setStart] = useState(value.start ?? report.period.start);
  const [end, setEnd] = useState(value.end ?? report.period.end);
  // India's day: the server's own clock is still on yesterday until 5:30 am.
  const today = indiaToday();
  const wrong = !start || !end || start > end;
  return (
    <form
      className={styles.dates}
      onSubmit={(event) => {
        event.preventDefault();
        if (!wrong) onChange(start, end);
      }}
    >
      <label>
        <span>From</span>
        <input
          type="date"
          value={start}
          max={end || today}
          onChange={(event) => setStart(event.target.value)}
        />
      </label>
      <label>
        <span>To</span>
        <input
          type="date"
          value={end}
          min={start}
          max={today}
          onChange={(event) => setEnd(event.target.value)}
        />
      </label>
      <Button
        type="submit"
        disabled={wrong}
        data-sx-feature="leakage_filters_dates_show"
      >
        Show these leads
      </Button>
    </form>
  );
}

export function LeakageFilters({
  report,
  value,
  busy,
  onChange,
}: {
  /** The last report read: it names the people, the courses and the sources. */
  report: LeakageReport;
  value: LeakageFilterValues;
  /** Another filter's numbers are on their way. */
  busy: boolean;
  onChange: (next: LeakageFilterValues) => void;
}) {
  // What the sheet holds stays while it slides away.
  const [sheet, setSheet] = useState<"more" | "dates">("more");
  const [open, setOpen] = useState(false);
  const show = (what: "more" | "dates") => {
    setSheet(what);
    setOpen(true);
  };
  const { people, courses, sources } = report.filters;
  const picked = [value.course, value.source].filter(Boolean).length;
  const own = value.period === "custom" && value.start && value.end;
  const period = own
    ? range(value.start!, value.end!)
    : PERIODS.find((item) => item.key === value.period)!.label;
  return (
    <div className={styles.filters} aria-busy={busy || undefined}>
      <Picker
        variant="chip"
        title="Leads that came in"
        ariaLabel={`Leads that came in: ${period}`}
        value={value.period}
        options={PERIODS}
        display={
          <span className={styles.pill}>
            <CalendarDays size={16} strokeWidth={2.2} aria-hidden="true" />
            {period}
          </span>
        }
        sxKeys={PERIODS.map((item) => item.key)}
        data-sx-feature="leakage_filters_period"
        onChange={(key) => {
          if (key === "custom") show("dates");
          else if (key)
            onChange({
              ...value,
              period: key as LeakagePeriodKey,
              start: null,
              end: null,
            });
        }}
        // The dates that count now open again, to be changed.
        onAgain={(key) => {
          if (key === "custom") show("dates");
        }}
      />
      {people.length > 1 || value.person ? (
        <Picker
          variant="chip"
          title="Salesperson"
          icon={<UsersRound size={16} strokeWidth={2.2} aria-hidden="true" />}
          value={value.person}
          options={people.map((person) => ({
            key: person.person_id,
            label: displayName(person.name),
            icon: (
              <Avatar
                name={displayName(person.name)}
                photoUrl={person.photo_url}
                size={24}
              />
            ),
          }))}
          all={{
            label: "Everyone",
            icon: <UsersRound size={18} strokeWidth={2} aria-hidden="true" />,
          }}
          data-sx-feature="leakage_filters_person"
          onChange={(person) => onChange({ ...value, person })}
        />
      ) : null}
      {courses.length > 1 || sources.length > 1 || picked ? (
        <button
          type="button"
          className={styles.more}
          aria-haspopup="dialog"
          aria-label={
            picked ? `Course and source, ${picked} chosen` : "Course and source"
          }
          data-on={picked ? "" : undefined}
          data-sx-feature="leakage_filters_more"
          onClick={() => {
            tick();
            show("more");
          }}
        >
          <SlidersHorizontal size={18} strokeWidth={2.2} aria-hidden="true" />
          {picked ? <b aria-hidden="true">{picked}</b> : null}
        </button>
      ) : null}
      <Sheet
        open={open}
        onClose={() => setOpen(false)}
        title={sheet === "dates" ? "Your own dates" : "Course and source"}
        data-sx-feature="leakage_filters_sheet"
      >
        {sheet === "dates" ? (
          <Dates
            value={value}
            report={report}
            onChange={(start, end) => {
              onChange({ ...value, period: "custom", start, end });
              setOpen(false);
            }}
          />
        ) : (
          <div className={styles.groups}>
            <Choices
              name="Course"
              all="All courses"
              value={value.course}
              choices={courses}
              feature="leakage_filters_course"
              onChange={(course) => onChange({ ...value, course })}
            />
            <Choices
              name="Source"
              all="All sources"
              value={value.source}
              choices={sources}
              feature="leakage_filters_source"
              onChange={(source) => onChange({ ...value, source })}
            />
          </div>
        )}
      </Sheet>
    </div>
  );
}
