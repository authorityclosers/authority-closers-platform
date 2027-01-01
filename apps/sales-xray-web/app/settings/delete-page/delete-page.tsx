"use client";

/**
 * Settings, Delete: a company or your account, in one place. A company says
 * what goes with it, then asks for one thing at a time: the plan's renewal
 * stopped, a new sign-in, its name typed. It is out of sight at once and any
 * of its owners has 30 days to take it back. The account keeps its own rules
 * (account-delete.tsx).
 */

import {
  Building2,
  CreditCard,
  LogOut,
  RefreshCw,
  RotateCcw,
  Trash2,
} from "lucide-react";
import Link from "next/link";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
} from "react";

import { DeleteAccountRow } from "../../account-delete";
import { useSalesXraySignOut } from "../../account-navigation";
import {
  CompaniesError,
  deleteCompany,
  lastDay,
  readMyCompanies,
  readWhatGoes,
  takeBackCompany,
  type MyCompanies,
  type WhatGoes,
} from "../../companies/my-companies";
import { notify } from "../../notice-center";
import { Button } from "../../ui/kit";
import { TestMark } from "../../welcome/start/test-mark";
import { useWorkspaceAccess } from "../../workspace-access";
import {
  PhoneAction,
  PhoneFold,
  PhoneRows,
  PhoneRowsGhost,
} from "../phone-rows";
import styles from "./delete-page.module.css";

const DELETE_PATH = "/settings/delete";

const reason = (error: unknown) =>
  error instanceof Error && error.message
    ? error.message
    : "Try again in a moment.";

const daysFromNow = (days: number) =>
  new Date(Date.now() + days * 864e5).toISOString();

const same = (typed: string, name: string) => {
  const plain = (text: string) =>
    text.trim().replace(/\s+/g, " ").toLowerCase();
  return plain(typed) !== "" && plain(typed) === plain(name);
};

export function DeletePage() {
  const access = useWorkspaceAccess();
  const here = access?.context?.tenantId ?? null;
  const [mine, setMine] = useState<MyCompanies | null>(null);
  const [failed, setFailed] = useState(false);
  const [again, setAgain] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  const [back, setBack] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    readMyCompanies(controller.signal)
      .then((found) => {
        if (controller.signal.aborted) return;
        setMine(found);
        setFailed(false);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [again]);

  async function takeBack(id: string, name: string) {
    if (back) return;
    setBack(id);
    try {
      setMine(await takeBackCompany(id));
      notify({ id: "company-back", tone: "success", title: `${name} is back` });
    } catch (error) {
      notify({
        id: "company-back",
        tone: "error",
        title: `${name} isn’t back`,
        message: reason(error),
      });
    }
    setBack(null);
  }

  const owned = (mine?.companies ?? [])
    .filter((each) => each.role === "owner")
    // The one that is open first: it is the one they mean.
    .sort((a, b) => Number(b.id === here) - Number(a.id === here));
  const closed = mine?.closed ?? [];
  return (
    <div className={styles.page}>
      {mine === null && !failed ? (
        <PhoneRowsGhost rows={[1]} label="Loading your companies" />
      ) : mine === null ? (
        <PhoneRows name="Your companies">
          <PhoneAction
            feature="settings_delete_again"
            icon={RefreshCw}
            title="Try again"
            sub="Your companies didn’t load."
            onTap={() => {
              setFailed(false);
              setAgain((value) => value + 1);
            }}
          />
        </PhoneRows>
      ) : owned.length ? (
        <PhoneRows label={owned.length > 1 ? "Your companies" : "Your company"}>
          {owned.map((each) => (
            <PhoneFold
              key={each.id}
              feature="settings_delete_company_open"
              icon={Building2}
              tone="problem"
              title={
                <>
                  Delete {each.name}
                  {each.test ? <TestMark after /> : null}
                </>
              }
              open={open === each.id}
              onToggle={(now) => setOpen(now ? each.id : null)}
            >
              {open === each.id ? (
                <DeleteCompany
                  id={each.id}
                  here={each.id === here}
                  onGone={(found, until) => {
                    setMine(found);
                    setOpen(null);
                    notify({
                      id: "company-gone",
                      tone: "success",
                      title: `${each.name} is deleted`,
                      message: `You can take it back until ${lastDay(until)}.`,
                    });
                  }}
                />
              ) : null}
            </PhoneFold>
          ))}
        </PhoneRows>
      ) : null}

      {closed.length ? (
        <PhoneRows label="Deleted">
          {closed.map((each) => (
            <PhoneAction
              key={each.id}
              feature="settings_delete_company_back"
              icon={RotateCcw}
              tone="leads"
              title={
                <>
                  {each.name}
                  {each.test ? <TestMark after /> : null}
                </>
              }
              sub={`Until ${lastDay(each.until)}`}
              value={back === each.id ? "Taking\u00a0back" : "Take\u00a0back"}
              adds
              busy={back === each.id}
              disabled={back !== null}
              label={`Take ${each.name} back`}
              onTap={() => void takeBack(each.id, each.name)}
            />
          ))}
        </PhoneRows>
      ) : null}

      <PhoneRows label="You">
        <DeleteAccountRow
          rows="always"
          companies={mine ?? undefined}
          onCompanies={setMine}
        />
      </PhoneRows>
    </div>
  );
}

type Step =
  | { state: "loading" }
  | { state: "error"; words: string }
  | { state: "ready"; goes: WhatGoes };

const many = (count: number) => count.toLocaleString("en-IN");

function DeleteCompany({
  id,
  here,
  onGone,
}: {
  id: string;
  /** The company that is open: the app opens elsewhere once it is gone. */
  here: boolean;
  onGone: (mine: MyCompanies, until: string) => void;
}) {
  const [step, setStep] = useState<Step>({ state: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [typed, setTyped] = useState("");
  const [fault, setFault] = useState("");
  const [sending, setSending] = useState(false);
  const pressed = useRef(false);
  const inputId = useId();
  const faultId = useId();
  // Signing in again opens this page.
  const { signOut, signingOut } = useSalesXraySignOut(() => DELETE_PATH);

  useEffect(() => {
    const controller = new AbortController();
    readWhatGoes(id, controller.signal)
      .then((goes) => {
        if (!controller.signal.aborted) setStep({ state: "ready", goes });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted)
          setStep({ state: "error", words: reason(error) });
      });
    return () => controller.abort();
  }, [id, attempt]);

  const check = useCallback(() => {
    setStep({ state: "loading" });
    setAttempt((value) => value + 1);
  }, []);

  if (step.state === "loading")
    return (
      <div className={styles.waits} role="status" aria-label="Checking">
        <span />
        <span />
        <span />
      </div>
    );
  if (step.state === "error")
    return (
      <div className={styles.inside}>
        <p className={styles.words}>{step.words}</p>
        <Button data-sx-feature="settings_delete_company_check" onClick={check}>
          Try again
        </Button>
      </div>
    );

  const { goes } = step;
  const facts = [
    { what: goes.people === 1 ? "person" : "people", count: goes.people },
    { what: goes.leads === 1 ? "lead" : "leads", count: goes.leads },
    {
      what: goes.recordings === 1 ? "recording" : "recordings",
      count: goes.recordings,
    },
    {
      what: goes.connections === 1 ? "connection" : "connections",
      count: goes.connections,
    },
  ].filter(({ count }) => count > 0);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pressed.current || !same(typed, goes.name)) return;
    pressed.current = true;
    setSending(true);
    setFault("");
    try {
      const { until, ...found } = await deleteCompany(id, typed);
      if (here) {
        // It is closed: this page opens again from where they still work, and
        // says until when the company can come back.
        // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- The closed company's pages must leave this document.
        window.location.assign(DELETE_PATH);
        return;
      }
      onGone(found, until);
    } catch (error) {
      if (
        error instanceof CompaniesError &&
        ["fresh_sign_in", "plan_renews", "not_open"].includes(error.code ?? "")
      )
        check();
      else setFault(reason(error));
    }
    pressed.current = false;
    setSending(false);
  }

  return (
    <div className={styles.inside}>
      {facts.length ? (
        <ul className={styles.goes} aria-label="What goes with it">
          {facts.map(({ what, count }) => (
            <li key={what}>
              <strong>{many(count)}</strong>
              <span>{what}</span>
            </li>
          ))}
        </ul>
      ) : null}
      <p className={styles.words}>
        {goes.people > 1 ? "After this nobody can open it. " : ""}
        {goes.other_owners.length
          ? `${goes.other_owners.join(" and ")} ${goes.other_owners.length === 1 ? "is" : "are"} told. `
          : ""}
        {goes.other_owners.length ? "Any owner" : "You"} can take it back until{" "}
        {lastDay(daysFromNow(goes.days_back))}. Nothing is erased before that
        day.
        {goes.paid_seats
          ? ` ${goes.paid_seats} paid ${goes.paid_seats === 1 ? "seat" : "seats"} stop working.`
          : ""}
      </p>
      {goes.plan_renews ? (
        <>
          <p className={styles.first}>First, stop the plan’s renewal</p>
          <div className={styles.keys}>
            <Link
              data-sx-feature="settings_delete_company_plan"
              className={styles.key}
              href="/settings/plan"
            >
              <CreditCard size={18} aria-hidden="true" /> Plan & billing
            </Link>
            <button
              data-sx-feature="settings_delete_company_check"
              type="button"
              className={styles.key}
              onClick={check}
            >
              <RefreshCw size={18} aria-hidden="true" /> Check again
            </button>
          </div>
        </>
      ) : !goes.fresh_sign_in ? (
        <>
          <p className={styles.first}>
            First sign in again, then delete it within {goes.fresh_minutes}{" "}
            minutes
          </p>
          <div className={styles.keys}>
            <button
              data-sx-feature="settings_delete_company_sign_out"
              type="button"
              className={styles.key}
              disabled={signingOut}
              onClick={() => void signOut()}
            >
              <LogOut size={18} aria-hidden="true" />
              {signingOut ? "Signing out" : "Sign out"}
            </button>
          </div>
        </>
      ) : (
        <form
          className={styles.typing}
          onSubmit={(event) => void submit(event)}
        >
          <label className={styles.first} htmlFor={inputId}>
            Type {goes.name}
          </label>
          <input
            data-sx-feature="settings_delete_company_typed"
            id={inputId}
            value={typed}
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="done"
            readOnly={sending}
            aria-invalid={fault ? true : undefined}
            aria-describedby={fault ? faultId : undefined}
            onChange={(event) => {
              setTyped(event.target.value);
              setFault("");
            }}
          />
          <p id={faultId} className={styles.fault} role="alert">
            {fault}
          </p>
          <button
            data-sx-feature="settings_delete_company_delete"
            data-sx-kind="submit"
            type="submit"
            className={styles.destroy}
            disabled={sending || !same(typed, goes.name)}
          >
            <Trash2 size={18} aria-hidden="true" />
            {sending ? "Deleting" : "Delete company"}
          </button>
        </form>
      )}
    </div>
  );
}
