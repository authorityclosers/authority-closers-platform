import Link from "next/link";
import { ArrowRight, User, Users, ListChecks } from "lucide-react";
import { Picker } from "../ui/picker";
import { type RoutingPerson } from "../leads/routing-client";
import { amount, recent, stepHref, type Draft, type Page } from "./data";
import { PageBadge } from "./sources";
import styles from "./wizard.module.css";

export type PlanChoice = "one" | "team" | "forms";
export type Plan = {
  mode: PlanChoice;
  people: string[];
  by_form: Record<string, string>;
  shares: number[];
  revision: number;
};

export function planFrom(
  draft: Draft | null,
  page: Page,
  revision: number,
): Plan {
  return draft?.plan
    ? { ...draft.plan, revision }
    : page.routing
      ? { ...page.routing, revision }
      : { mode: "forms", people: [], by_form: {}, shares: [], revision };
}

const choices = [
  {
    mode: "one",
    title: "One person",
    text: "Every lead goes to one salesperson.",
    icon: User,
  },
  {
    mode: "team",
    title: "A team",
    text: "Your chosen salespeople take turns.",
    icon: Users,
  },
  {
    mode: "forms",
    title: "A different person per form",
    text: "Pick the forms, then a salesperson for each one.",
    icon: ListChecks,
  },
] as const;

export function RoutePlan({
  page,
  plan,
  people,
  update,
  all,
  setAll,
}: {
  page: Page;
  plan: Plan;
  people: RoutingPerson[];
  update: (plan: Plan) => void;
  all: boolean;
  setAll: (value: boolean) => void;
}) {
  const percent = plan.shares.length > 0;
  const total = plan.shares.reduce((sum, share) => sum + share, 0);
  return (
    <>
      <PageBadge page={page}>
        {page.form_count !== null && (
          <span>{amount(page.form_count, "form")}</span>
        )}
        <Link href={stepHref("page")}>Change Page</Link>
      </PageBadge>
      <h1>What should happen with this Page’s leads?</h1>
      <p className={styles.helper}>
        {page.last_lead_at
          ? `Last lead ${recent(page.last_lead_at).toLowerCase()}`
          : "Choose who gets new leads from this Page."}
      </p>
      <h2 className={styles.planHeading}>
        <i aria-hidden="true">1</i> Who gets the leads?
      </h2>
      <div className={styles.planGrid}>
        {choices.map((choice) => (
          <label
            key={choice.mode}
            data-picked={plan.mode === choice.mode}
            className={styles.planOption}
          >
            <input
              name="lead-plan"
              type="radio"
              checked={plan.mode === choice.mode}
              onChange={() => {
                update({
                  ...plan,
                  mode: choice.mode,
                  people: [],
                  by_form: {},
                  shares: [],
                });
              }}
            />
            <span className={styles.planIcon}>
              <choice.icon size={24} />
            </span>
            <span>
              <b>{choice.title}</b>
              <small>{choice.text}</small>
            </span>
          </label>
        ))}
      </div>
      {plan.mode === "one" && (
        <div className={styles.planPicker}>
          <Picker
            title="Salesperson"
            label="Salesperson"
            value={plan.people[0] ?? null}
            options={people.map((person) => ({
              key: person.person_id,
              label: person.name + (person.on_leave ? " · on leave" : ""),
            }))}
            placeholder="Choose a salesperson"
            disabled={!people.length}
            onChange={(id) => update({ ...plan, people: id ? [id] : [] })}
            mode="float"
          />
        </div>
      )}
      {plan.mode === "team" && (
        <section className={styles.teamStrip}>
          <div className={styles.teamHeader}>
            <h2>Salespeople taking leads</h2>
            <label>
              <input
                type="checkbox"
                checked={percent}
                disabled={!plan.people.length}
                onChange={(event) =>
                  update({
                    ...plan,
                    shares: event.target.checked
                      ? plan.people.map(() => 0)
                      : [],
                  })
                }
              />{" "}
              Set each person’s share
            </label>
          </div>
          <div className={styles.teamPeople}>
            {people.map((person) => {
              const index = plan.people.indexOf(person.person_id);
              return (
                <div className={styles.teamPerson} key={person.person_id}>
                  <label>
                    <input
                      type="checkbox"
                      checked={index >= 0}
                      onChange={() => {
                        const next =
                          index < 0
                            ? [...plan.people, person.person_id]
                            : plan.people.filter(
                                (id) => id !== person.person_id,
                              );
                        update({
                          ...plan,
                          people: next,
                          shares: percent
                            ? next.map(
                                (id) =>
                                  plan.shares[plan.people.indexOf(id)] ?? 0,
                              )
                            : [],
                        });
                      }}
                    />
                    {person.name}
                    {person.on_leave && <small>On leave</small>}
                  </label>
                  {percent && index >= 0 && (
                    <input
                      type="number"
                      min={0}
                      max={100}
                      value={plan.shares[index]}
                      aria-label={`${person.name}’s share`}
                      onChange={(event) =>
                        update({
                          ...plan,
                          shares: plan.shares.map((share, at) =>
                            at === index
                              ? Math.max(
                                  0,
                                  Math.min(100, Number(event.target.value)),
                                )
                              : share,
                          ),
                        })
                      }
                    />
                  )}
                </div>
              );
            })}
          </div>
          <p className={styles.helper}>
            {percent
              ? `Shares add up to ${total}%.`
              : `${people.filter((person) => plan.people.includes(person.person_id) && person.available).length} salespeople take turns now.`}
          </p>
        </section>
      )}
      <h2 className={styles.planHeading}>
        <i aria-hidden="true">2</i> Which forms send leads?
      </h2>
      <div className={styles.planGrid} data-layout="two">
        <label className={styles.planOption} data-picked={all}>
          <input
            name="form-scope"
            type="radio"
            checked={all}
            disabled={plan.mode === "forms"}
            onChange={() => setAll(true)}
          />
          <span>
            <b>All forms, now and later</b>
            <small>
              {plan.mode === "forms"
                ? "Choose one person or a team to use the same plan for all forms."
                : "Every form on the Page follows the same plan."}
            </small>
          </span>
        </label>
        <label className={styles.planOption} data-picked={!all}>
          <input
            name="form-scope"
            type="radio"
            checked={!all}
            onChange={() => setAll(false)}
          />
          <span>
            <b>Only the forms I choose</b>
            <small>New leads from other forms wait for you to assign.</small>
          </span>
        </label>
      </div>
      <div className={styles.planPreview}>
        <b>What this means</b>
        <span>{all ? "All forms, now and later" : "The forms you choose"}</span>
        <ArrowRight aria-hidden="true" size={16} />
        <span>
          {plan.mode === "forms"
            ? "A salesperson for each form"
            : plan.mode === "team"
              ? percent
                ? "Your team shares leads"
                : "Your team takes turns"
              : (people.find((person) => person.person_id === plan.people[0])
                  ?.name ?? "One salesperson")}
        </span>
        {!all && <span>Other leads wait for you to assign.</span>}
      </div>
    </>
  );
}
