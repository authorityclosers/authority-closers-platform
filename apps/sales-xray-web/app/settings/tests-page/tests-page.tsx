"use client";

/**
 * Settings, Tests: everything made to try things out, in one place. Test
 * companies of yours, then the test leads of the company that is open. What was
 * made up goes with one tap, and comes back with one; test leads that may be
 * real people are shown first, by the way they came.
 */

import {
  Building2,
  Check,
  FlaskConical,
  Plus,
  RotateCcw,
  Trash2,
  UserRound,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  bringTestLeadsBack,
  clearTestCompanies,
  clearTestLeads,
  makeTestLeads,
  markTestCompany,
  readMyCompanies,
  readTestLeads,
  takeBackCompany,
  type MyCompanies,
  type TestLeads,
} from "../../companies/my-companies";
import { leadLink } from "../../leads/leads-client";
import { notify } from "../../notice-center";
import { requestWorkspace } from "../../call-ownership";
import { NEW_TEST_PATH } from "../../welcome/setup-state";
import { useWorkspaceAccess } from "../../workspace-access";
import {
  PhoneAction,
  PhoneFold,
  PhoneLink,
  PhoneRows,
  PhoneRowsGhost,
} from "../phone-rows";
import styles from "./tests-page.module.css";

const reason = (error: unknown) =>
  error instanceof Error && error.message
    ? error.message
    : "Try again in a moment.";

const count = (many: number, one: string, more = `${one}s`) =>
  `${many} ${many === 1 ? one : more}`;

type Found = Readonly<{ mine: MyCompanies; leads: TestLeads }>;

export function TestsPage() {
  const access = useWorkspaceAccess();
  const here = access?.context?.tenantId ?? null;
  // Every change says whose screen it is and which company it shows.
  const sender = access?.context ?? null;
  const [found, setFound] = useState<Found | null>(null);
  const [failed, setFailed] = useState(false);
  const [again, setAgain] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const sending = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      readMyCompanies(controller.signal),
      readTestLeads(controller.signal),
    ])
      .then(([mine, leads]) => {
        if (controller.signal.aborted) return;
        setFound({ mine, leads });
        setFailed(false);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [again, here]);

  const act = useCallback(
    async (what: string, run: () => Promise<Partial<Found>>) => {
      if (sending.current) return;
      sending.current = true;
      setBusy(what);
      try {
        const changed = await run();
        setFound((old) => (old ? { ...old, ...changed } : old));
      } catch (error) {
        notify({
          id: "tests",
          tone: "error",
          title: "Not changed",
          message: reason(error),
        });
        // Part of it may be done: show what is so now.
        setAgain((value) => value + 1);
      }
      sending.current = false;
      setBusy(null);
    },
    [],
  );

  if (!found)
    return failed ? (
      <PhoneRows name="Tests">
        <PhoneAction
          feature="settings_tests_again"
          icon={RotateCcw}
          title="Try again"
          sub="Your tests didn’t load."
          onTap={() => {
            setFailed(false);
            setAgain((value) => value + 1);
          }}
        />
      </PhoneRows>
    ) : (
      <PhoneRowsGhost rows={[2, 4]} label="Loading your tests" />
    );

  const { mine, leads } = found;
  const tests = mine.companies.filter((each) => each.test);
  const current = mine.companies.find((each) => each.id === here);
  const cleared = mine.closed.filter((each) => each.via === "tests");
  // One that holds anything real goes by its name, in Settings, Delete.
  const sweeps = tests.filter((each) => each.clears);
  const inTest = sweeps.some((each) => each.id === here);
  // Leads nobody made up here. A company's own leads go out of sight with it.
  const kinds = inTest ? [] : (leads.kinds ?? []);
  const others = inTest ? 0 : (leads.others ?? 0);
  const madeUp = inTest ? 0 : leads.total - others;
  const people = current?.people ?? 0;
  const goes = [
    sweeps.length ? count(sweeps.length, "company", "companies") : null,
    madeUp + others ? count(madeUp + others, "lead") : null,
  ].filter(Boolean);
  const back = [
    cleared.length ? count(cleared.length, "company", "companies") : null,
    leads.cleared ? count(leads.cleared, "lead") : null,
  ].filter(Boolean);

  const mark = (test: boolean, peopleReal = false) =>
    act("mark", async () => {
      const after = await markTestCompany(current!.id, test, peopleReal);
      return { mine: after, leads: await readTestLeads() };
    });
  /** With the others' number, they go too: this person saw what they are. */
  const clearAll = (shown?: number) =>
    act("clear", async () => {
      const next =
        madeUp || shown ? await clearTestLeads(sender, shown) : found.leads;
      if (!sweeps.length) return { leads: next };
      const after = await clearTestCompanies();
      // The company they stand in went too: the app opens where they still work.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- The closed company's pages must leave this document.
      if (inTest) window.location.assign("/");
      return { leads: next, mine: after };
    });
  const bringBack = () =>
    act("back", async () => {
      const next = leads.cleared
        ? await bringTestLeadsBack(sender)
        : found.leads;
      let after = mine;
      for (const each of cleared) after = await takeBackCompany(each.id);
      return { leads: next, mine: after };
    });

  return (
    <div className={styles.page}>
      <PhoneRows label="Test companies">
        {tests.map((each) =>
          each.id === here ? (
            <PhoneLink
              key={each.id}
              icon={Building2}
              tone="company"
              title={each.name}
              value="Open now"
            />
          ) : (
            <PhoneAction
              key={each.id}
              feature="settings_tests_company_open"
              icon={Building2}
              tone="company"
              title={each.name}
              opens
              onTap={() => requestWorkspace(each.id, "/")}
            />
          ),
        )}
        {current?.role === "owner" && current.test && people ? (
          <PhoneFold
            feature="settings_tests_company_real_open"
            icon={Check}
            title={`${current.name} isn’t a test`}
          >
            <p className={styles.words}>
              {people === 1
                ? "Is the 1 lead you didn’t make up a real person?"
                : `Are the ${people} leads you didn’t make up real people?`}
            </p>
            <div className={styles.keys}>
              <button
                data-sx-feature="settings_tests_people_real"
                type="button"
                className={styles.key}
                disabled={busy !== null}
                onClick={() => void mark(false, true)}
              >
                Yes, {people === 1 ? "a real lead" : "real leads"}
              </button>
              <button
                data-sx-feature="settings_tests_people_tests"
                type="button"
                className={styles.key}
                disabled={busy !== null}
                onClick={() => void mark(false)}
              >
                No, {people === 1 ? "a test" : "tests"}
              </button>
            </div>
          </PhoneFold>
        ) : current?.role === "owner" && current.test ? (
          <PhoneAction
            feature="settings_tests_company_real"
            icon={Check}
            title={`${current.name} isn’t a test`}
            busy={busy === "mark"}
            disabled={busy !== null}
            onTap={() => void mark(false)}
          />
        ) : null}
        <PhoneLink
          feature="settings_tests_company_new"
          icon={Plus}
          tone="leads"
          title="New test company"
          href={NEW_TEST_PATH}
        />
        {current?.role === "owner" && !current.test ? (
          <PhoneFold
            feature="settings_tests_company_mark_open"
            icon={FlaskConical}
            title={`Make ${current.name} a test`}
          >
            <p className={styles.words}>
              Its leads leave every number. Nothing is deleted.
            </p>
            <button
              data-sx-feature="settings_tests_company_mark"
              type="button"
              className={styles.key}
              disabled={busy !== null}
              onClick={() => void mark(true)}
            >
              It’s a test
            </button>
          </PhoneFold>
        ) : null}
      </PhoneRows>

      <PhoneRows
        label={current ? `Test leads in ${current.name}` : "Test leads"}
      >
        {leads.leads.map((lead) => (
          <PhoneLink
            key={lead.id}
            feature="settings_tests_lead_open"
            icon={UserRound}
            tone="calls"
            title={lead.name}
            value={lead.stage}
            href={leadLink(lead.id)}
          />
        ))}
        {leads.total > leads.leads.length ? (
          <PhoneLink
            icon={FlaskConical}
            title={`${leads.total - leads.leads.length} more`}
          />
        ) : null}
        <PhoneAction
          feature="settings_tests_leads_make"
          icon={Plus}
          tone="leads"
          title={busy === "make" ? "Making them" : "Make 3 test leads"}
          busy={busy === "make"}
          disabled={busy !== null}
          onTap={() =>
            void act("make", async () => ({
              leads: await makeTestLeads(sender),
            }))
          }
        />
      </PhoneRows>

      {goes.length || back.length ? (
        <PhoneRows name="All tests">
          {others ? (
            <PhoneFold
              feature="settings_tests_clear_open"
              icon={Trash2}
              tone="problem"
              title="Clear all tests"
              sub={goes.join(", ")}
            >
              <p className={styles.words}>
                {others === 1 ? "This one" : "These"} may be real:
              </p>
              <ul className={styles.kinds}>
                {kinds.map((kind) => (
                  <li key={kind.source}>
                    <span>{kind.label}</span>
                    <strong>{kind.count}</strong>
                  </li>
                ))}
              </ul>
              <div className={styles.keys}>
                <button
                  data-sx-feature="settings_tests_clear_all"
                  type="button"
                  className={styles.key}
                  data-danger=""
                  disabled={busy !== null}
                  onClick={() => void clearAll(others)}
                >
                  Clear {others === 1 ? "it" : "them"} too
                </button>
                {madeUp || sweeps.length ? (
                  <button
                    data-sx-feature="settings_tests_clear_made_up"
                    type="button"
                    className={styles.key}
                    disabled={busy !== null}
                    onClick={() => void clearAll()}
                  >
                    Clear the rest
                  </button>
                ) : null}
              </div>
            </PhoneFold>
          ) : goes.length ? (
            <PhoneAction
              feature="settings_tests_clear"
              icon={Trash2}
              tone="problem"
              danger
              title={busy === "clear" ? "Clearing" : "Clear all tests"}
              sub={goes.join(", ")}
              busy={busy === "clear"}
              disabled={busy !== null}
              onTap={() => void clearAll()}
            />
          ) : null}
          {back.length ? (
            <PhoneAction
              feature="settings_tests_back"
              icon={RotateCcw}
              tone="leads"
              title={busy === "back" ? "Bringing back" : "Bring back"}
              sub={back.join(", ")}
              busy={busy === "back"}
              disabled={busy !== null}
              onTap={() => void bringBack()}
            />
          ) : null}
        </PhoneRows>
      ) : null}
    </div>
  );
}
