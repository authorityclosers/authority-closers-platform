"use client";

/** The company: its table, name, hours, holidays and who gets a new lead. */
import {
  Clock,
  Crown,
  CreditCard,
  Image as ImageIcon,
  Inbox,
  Mail,
  MapPin,
  PartyPopper,
  Plus,
  Route,
  SignpostBig,
  Tag,
} from "lucide-react";
import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";

import { indiaToday } from "../../dashboard/home-day";
import { useHomeRead } from "../../dashboard/home-load";
import { commandId, saveWorkHours } from "../../leads/leads-client";
import { Skeleton } from "../../ui/kit";
import {
  onThePath,
  readCompany,
  type CompanyProfile,
} from "../../welcome/company/company-client";
import { worldOf } from "../../welcome/company/grounds";
import { boardWords, priceOf } from "../../welcome/company/price";
import { SELL_PATH } from "../../welcome/setup-state";
import {
  organisationDetailFields,
  readOrganisationSettings,
  saveOrganisationSettings,
  type OrganisationDetails,
} from "../organisation-api";
import { can } from "../roles";
import { canBeOff, dayOffWords, MOST_DAYS_OFF } from "../setup/days-off";
import { useLeadSplit } from "../setup/lead-split";
import {
  clock,
  DAYS,
  hoursChanged,
  hoursDraft,
  hoursPayload,
  hoursProblem,
  type HoursDraft,
} from "../setup/work-hours-card";
import { BUY_SEATS_HREF } from "../seats-panel";
import { Field, Go, Line, Lines, longWords, Pick, styles, Toggle } from "./kit";
import { firstOf, holidaysAhead } from "./people";
import { Screen } from "./screen";
import { turnsShot } from "./shots";
import { said, useSave, useTeam } from "./team-data";

const ModelWorld = dynamic(
  () =>
    import("../../welcome/model/model-world").then((part) => part.ModelWorld),
  { ssr: false },
);

/** What stands on the company's table. */
function tableOf(profile: CompanyProfile | null) {
  const sale = profile?.answers.usual_sale;
  const steps = profile?.path
    ? onThePath(profile.path.mine ?? profile.path.stages)
    : [];
  return {
    steps: steps.length,
    price:
      sale?.low && sale.state !== "later"
        ? boardWords(priceOf(sale.low, sale.high), sale.count ?? "once")
        : "",
  };
}

export function CompanyTable({ whole }: { whole: boolean }) {
  const { viewer } = useTeam();
  const profile = useHomeRead("steps:company", readCompany).value;
  const { price, steps } = tableOf(profile);
  return (
    <div
      className={styles.model}
      role="img"
      aria-label={`${viewer.company}’s table`}
    >
      <ModelWorld
        className={styles.modelFill}
        world={worldOf(profile?.trade?.scene)}
        stage={!whole ? "chosen" : steps ? "ready" : price ? "price" : "chosen"}
        name={viewer.company}
        price={whole ? price : ""}
      />
    </div>
  );
}

export function CompanyScreen() {
  const { viewer, team, owners, seats, go, people } = useTeam();
  const profile = useHomeRead("steps:company", readCompany).value;
  const split = useLeadSplit();
  const { price, steps } = tableOf(profile);
  const manages = can(viewer.role, "org.manage");
  const hours = team?.settings.work_hours ?? null;
  const open = hoursDraft(hours);
  const today = indiaToday();
  const free = hours?.days_off;
  const count =
    owners?.owners.filter((owner) => !owner.closing).length ??
    people.filter((person) => person.role === "owner").length;
  const need =
    !manages || !team
      ? null
      : !profile?.trade
        ? {
            title: "Say what you sell",
            button: "Choose it",
            href: SELL_PATH,
          }
        : !open.set
          ? {
              title: "Set your work hours",
              button: "Set the hours",
              go: "hours" as const,
            }
          : free && !free.some((day) => day >= today)
            ? {
                title: "Add your holidays",
                button: "Choose the days",
                go: "holidays" as const,
              }
            : null;
  return (
    <Screen>
      <h1 data-long={longWords(need?.title ?? viewer.company)}>
        {need?.title ?? viewer.company}
      </h1>
      {need ? (
        <div className={styles.act}>
          <Go
            feature="team_steps_company_need"
            href={need.href}
            onClick={need.go ? () => go(need.go!) : undefined}
          >
            {need.button}
          </Go>
        </div>
      ) : null}
      <Lines>
        <Line
          feature="team_steps_company_details"
          icon={SignpostBig}
          label="Name and logo"
          onClick={manages ? () => go("details") : undefined}
        />
        <Line
          feature="team_steps_company_sell"
          icon={Tag}
          label="What you sell"
          value={price || profile?.trade?.tile}
          href={manages ? SELL_PATH : undefined}
        />
        <Line
          feature="team_steps_company_stages"
          icon={Route}
          label="Road to a sale"
          value={steps ? `${steps} steps` : ""}
          href="/settings/stages"
        />
        {team ? (
          <Line
            feature="team_steps_company_hours"
            icon={Clock}
            label="Open"
            value={openWords(open, today)
              .replace(/^Open until (.*) today$/, "Until $1")
              .replace(/^When.*/, "Not set")}
            onClick={manages ? () => go("hours") : undefined}
          />
        ) : null}
        {free ? (
          <Line
            feature="team_steps_company_holidays"
            icon={PartyPopper}
            label="Holidays"
            value={free.filter((day) => day >= today).length || "None"}
            onClick={manages ? () => go("holidays") : undefined}
          />
        ) : null}
        {split.status === "ready" ? (
          <Line
            feature="team_steps_company_share"
            icon={Inbox}
            label="New leads"
            value={split.on ? "By share" : "In turn"}
            onClick={() => go("share")}
          />
        ) : null}
        <Line
          feature="team_steps_owners"
          icon={Crown}
          label="Owners"
          value={
            count > 1 ? count : viewer.role === "owner" ? "Only you" : "One"
          }
          onClick={() => go("owners")}
        />
        {can(viewer.role, "billing.view") ? (
          <Line
            feature="team_steps_company_plan"
            icon={CreditCard}
            label="Plan"
            value={
              seats && !seats.exempt && seats.totalSeats
                ? `${seats.totalSeats} places`
                : ""
            }
            href={BUY_SEATS_HREF}
          />
        ) : null}
      </Lines>
    </Screen>
  );
}

/* ---------- Name and logo ---------- */

export function DetailsScreen() {
  const { viewer, refresh, back } = useTeam();
  const [saved, setSaved] = useState<OrganisationDetails | null>(null);
  const [logo, setLogo] = useState(false);
  const [failed, setFailed] = useState(false);
  const [name, setName] = useState<string | null>(null);
  const [city, setCity] = useState<string | null>(null);
  const { busy, save } = useSave("The name was not saved");
  const attempt = useRef<{ said: string; key: string } | null>(null);
  useEffect(() => {
    const control = new AbortController();
    readOrganisationSettings(viewer.tenantId, control.signal).then(
      (value) => {
        setSaved(value);
        setLogo(!!value.logo_url);
      },
      () => {
        if (!control.signal.aborted) setFailed(true);
      },
    );
    return () => control.abort();
  }, [viewer.tenantId]);
  const manages = can(viewer.role, "org.manage");
  const newName = name ?? saved?.name ?? "";
  const newCity = city ?? saved?.city ?? "";
  const changed =
    !!saved && (newName.trim() !== saved.name || newCity.trim() !== saved.city);
  return (
    <Screen
      foot={
        saved && manages ? (
          <Go
            feature="team_steps_details_save"
            disabled={!changed || !newName.trim()}
            busy={busy}
            onClick={() =>
              void save(async () => {
                const details = Object.fromEntries(
                  organisationDetailFields.map((field) => [
                    field,
                    saved[field],
                  ]),
                ) as OrganisationDetails;
                details.name = newName.trim();
                details.city = newCity.trim();
                const words = JSON.stringify(details);
                if (attempt.current?.said !== words)
                  attempt.current = { said: words, key: commandId() };
                await saveOrganisationSettings(
                  viewer.tenantId,
                  details,
                  attempt.current.key,
                );
                said("Saved");
                refresh();
                back();
              })
            }
          >
            Save
          </Go>
        ) : undefined
      }
    >
      <h1>Name and logo</h1>
      {saved ? (
        <>
          <Field
            feature="team_steps_details_name"
            aria-label="The company’s name"
            value={newName}
            maxLength={120}
            readOnly={!manages}
            autoCapitalize="words"
            onChange={(event) => setName(event.target.value)}
          />
          <Lines>
            <li>
              <label className={styles.setting}>
                <span>
                  <MapPin aria-hidden="true" /> City
                </span>
                <input
                  data-sx-feature="team_steps_details_city"
                  data-sx-kind="change"
                  value={newCity}
                  maxLength={80}
                  readOnly={!manages}
                  placeholder="City"
                  onChange={(event) => setCity(event.target.value)}
                />
              </label>
            </li>
            <Line
              feature="team_steps_details_logo"
              icon={ImageIcon}
              label="Logo"
              value={logo ? "Change" : "Add one"}
              href="/settings/organisation"
            />
            <Line
              feature="team_steps_details_join"
              icon={Mail}
              label="Join by company e-mail"
              href="/settings/organisation"
            />
          </Lines>
        </>
      ) : failed ? (
        <p className={styles.sub}>
          The details did not load. Check your connection and open this again.
        </p>
      ) : (
        <Skeleton height={66} radius={24} />
      )}
    </Screen>
  );
}

/* ---------- Work hours ---------- */

/** "Open until 7 pm today", from the hours as they stand on this screen. */
export function openWords(draft: HoursDraft, today: string): string {
  if (!draft.set || !draft.days.length) return "When do you work?";
  const day = (new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7;
  if (draft.off?.includes(today) || !draft.days.includes(day))
    return "Closed today";
  return `Open until ${clock(draft.end).replace(":00", "")} today`;
}

const LONG = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];

export function HoursScreen() {
  const { team, viewer, refresh, back } = useTeam();
  const current = team?.settings.work_hours ?? null;
  const [changed, setChanged] = useState<HoursDraft | null>(null);
  const { busy, save } = useSave("The hours were not saved");
  const draft = changed ?? { ...hoursDraft(current), set: true };
  const manages = can(viewer.role, "org.manage");
  const set = (part: Partial<HoursDraft>) => setChanged({ ...draft, ...part });
  const problem = hoursProblem(draft);
  if (!team)
    return (
      <Screen>
        <h1>The hours did not load</h1>
        <p className={styles.sub}>Check your connection and open this again.</p>
      </Screen>
    );
  const time = (label: string, value: string, put: (value: string) => void) => (
    <input
      data-sx-feature="team_steps_hours_time"
      data-sx-kind="change"
      type="time"
      aria-label={label}
      value={value}
      disabled={!manages}
      onChange={(event) => event.target.value && put(event.target.value)}
    />
  );
  return (
    <Screen
      foot={
        manages ? (
          <Go
            feature="team_steps_hours_save"
            disabled={!!problem || !hoursChanged(draft, current)}
            busy={busy}
            onClick={() =>
              void save(async () => {
                await saveWorkHours(
                  team.settings.revision,
                  hoursPayload(draft, current),
                );
                said("Hours saved");
                refresh();
                back();
              })
            }
          >
            Save
          </Go>
        ) : undefined
      }
    >
      <h1>{openWords(draft, indiaToday())}</h1>
      <div className={styles.days} role="group" aria-label="Work days">
        {DAYS.map((day, at) => (
          <button
            key={day}
            data-sx-feature="team_steps_hours_day"
            data-sx-kind="change"
            type="button"
            aria-label={LONG[at]}
            aria-pressed={draft.days.includes(at)}
            disabled={!manages}
            onClick={() =>
              set({
                days: draft.days.includes(at)
                  ? draft.days.filter((item) => item !== at)
                  : [...draft.days, at].sort((a, b) => a - b),
              })
            }
          >
            {day.slice(0, 1)}
          </button>
        ))}
      </div>
      <div className={`${styles.plate} ${styles.list}`}>
        <div className={styles.setting}>
          <span>Work</span>
          <span className={styles.times}>
            {time("Work starts", draft.start, (start) => set({ start }))} to{" "}
            {time("Work ends", draft.end, (end) => set({ end }))}
          </span>
        </div>
        <Toggle
          feature="team_steps_hours_lunch"
          title="Lunch"
          on={draft.lunch !== null}
          disabled={!manages}
          onChange={(on) =>
            set({ lunch: on ? { start: "13:00", end: "14:00" } : null })
          }
        />
        {draft.lunch ? (
          <div className={styles.setting}>
            <span>Lunch is</span>
            <span className={styles.times}>
              {time("Lunch starts", draft.lunch.start, (start) =>
                set({ lunch: { ...draft.lunch!, start } }),
              )}{" "}
              to{" "}
              {time("Lunch ends", draft.lunch.end, (end) =>
                set({ lunch: { ...draft.lunch!, end } }),
              )}
            </span>
          </div>
        ) : null}
        <Toggle
          feature="team_steps_hours_hold"
          title="New leads wait until you open"
          on={draft.pause}
          disabled={!manages}
          onChange={(pause) => set({ pause })}
        />
      </div>
      <p className={styles.sub} data-tone={problem ? "action" : undefined}>
        {problem ?? "Nobody is reminded or counted outside these hours."}
      </p>
    </Screen>
  );
}

/* ---------- Holidays ---------- */

export function HolidaysScreen() {
  const { team, viewer, refresh, back } = useTeam();
  const current = team?.settings.work_hours ?? null;
  const today = indiaToday();
  const saved = current?.days_off ?? null;
  const [chosen, setChosen] = useState<string[] | null>(null);
  // Days once switched off here stay in the list, to switch on again.
  const [added, setAdded] = useState<string[]>([]);
  const [picking, setPicking] = useState(false);
  const [day, setDay] = useState("");
  const { busy, save } = useSave("The holidays were not saved");
  const off = chosen ?? saved ?? [];
  const fixed = holidaysAhead(today);
  const own = [...new Set([...(saved ?? []), ...added])]
    .filter((date) => date >= today && !fixed.some((item) => item.day === date))
    .map((date) => ({ name: "", day: date }));
  const days = [...fixed, ...own].sort((a, b) => a.day.localeCompare(b.day));
  const manages = can(viewer.role, "org.manage");
  if (!team || !saved || !hoursDraft(current).set)
    return (
      <Screen>
        <h1>{team ? "First set your work hours" : "This did not load"}</h1>
        <p className={styles.sub}>
          {team
            ? "Holidays are days without work, so the hours come first."
            : "Check your connection and open this again."}
        </p>
        {team && manages ? <GoToHours /> : null}
      </Screen>
    );
  const same = [...off].sort().join() === [...saved].sort().join();
  const turn = (date: string, on: boolean) =>
    setChosen(
      on ? [...new Set([...off, date])].sort() : off.filter((d) => d !== date),
    );
  return (
    <Screen
      foot={
        manages ? (
          <Go
            feature="team_steps_holidays_save"
            disabled={same}
            busy={busy}
            onClick={() =>
              void save(async () => {
                await saveWorkHours(
                  team.settings.revision,
                  hoursPayload({ ...hoursDraft(current), off }, current),
                );
                said("Holidays saved");
                refresh();
                back();
              })
            }
          >
            Save
          </Go>
        ) : undefined
      }
    >
      <h1>Closed on these days?</h1>
      <div className={`${styles.plate} ${styles.list}`}>
        {days.map((item) => (
          <Toggle
            key={item.day}
            feature="team_steps_holidays_day"
            title={item.name || dayOffWords(item.day, today)}
            text={item.name ? dayOffWords(item.day, today) : undefined}
            on={off.includes(item.day)}
            disabled={!manages}
            onChange={(on) => turn(item.day, on)}
          />
        ))}
        {picking ? (
          <div className={styles.setting}>
            <input
              data-sx-feature="team_steps_holidays_pick"
              data-sx-kind="change"
              type="date"
              aria-label="Another day"
              min={today}
              value={day}
              onChange={(event) => setDay(event.target.value)}
            />
            <button
              data-sx-feature="team_steps_holidays_add"
              type="button"
              className={styles.mini}
              disabled={
                !canBeOff(day, today) ||
                day < today ||
                off.length >= MOST_DAYS_OFF
              }
              onClick={() => {
                setAdded((all) => [...all, day]);
                turn(day, true);
                setDay("");
                setPicking(false);
              }}
            >
              Add
            </button>
          </div>
        ) : null}
      </div>
      {manages && !picking ? (
        <button
          data-sx-feature="team_steps_holidays_more"
          type="button"
          className={styles.more}
          onClick={() => setPicking(true)}
        >
          <Plus aria-hidden="true" /> Add a day
        </button>
      ) : null}
    </Screen>
  );
}

function GoToHours() {
  const { go } = useTeam();
  return (
    <div className={styles.act}>
      <Go feature="team_steps_company_hours" onClick={() => go("hours")}>
        Set the hours
      </Go>
    </div>
  );
}

/* ---------- Who gets a new lead ---------- */

export function ShareScreen() {
  const { standing, wide, back } = useTeam();
  const split = useLeadSplit();
  const { busy, save } = useSave("That was not saved");
  const sellers = standing.filter((person) => person.step === 0);
  return (
    <Screen
      shot={turnsShot(sellers, wide)}
      size="low"
      alt="New leads go to each seller"
      foot={
        split.canEdit ? (
          <Go
            feature="team_steps_share_save"
            disabled={!split.changed || !split.valid}
            busy={busy || split.busy}
            onClick={() =>
              void save(async () => {
                if (!(await split.save())) throw new Error("not saved");
                said(
                  split.on ? "New leads go by share" : "New leads go in turn",
                );
                back();
              })
            }
          >
            Save
          </Go>
        ) : undefined
      }
    >
      <h1>Who gets a new lead?</h1>
      {split.status === "loading" ? (
        <Skeleton height={180} radius={24} />
      ) : (
        <div className={styles.picks} data-tight="">
          <Pick
            feature="team_steps_share_choose"
            title="Each in turn"
            on={!split.on}
            disabled={!split.canEdit}
            onPick={() => split.setOn(false)}
          />
          <Pick
            feature="team_steps_share_choose"
            title="By share"
            text={
              split.on
                ? split.parts
                    .filter((part) => part.share > 0)
                    .map((part) => `${firstOf(part.name)} ${part.share}%`)
                    .join(", ")
                : null
            }
            on={split.on}
            disabled={!split.canEdit}
            onPick={() => split.setOn(true)}
          />
        </div>
      )}
      <Lines>
        <Line
          feature="team_steps_share_rules"
          icon={MapPin}
          label="By place, language or product"
          href="/settings/lead-rules"
        />
      </Lines>
    </Screen>
  );
}
