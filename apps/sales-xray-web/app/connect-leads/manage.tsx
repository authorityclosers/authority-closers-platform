import Link from "next/link";
import {
  Bell,
  Clock,
  Inbox,
  Search,
  SlidersHorizontal,
  Send,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Picker } from "../ui/picker";
import { displayName } from "../display-name";
import { useBackClose } from "@ac/ui/kit/back-close";

import { metaRequest } from "../organisation/setup/meta-client";
import type { RoutingPerson } from "../leads/routing-client";
import {
  amount,
  connectedBy,
  dateText,
  recent,
  stepHref,
  type Form,
  type Page,
} from "./data";
import { FormActions } from "./form-actions";
import { TestLead } from "./results";
import { PageAvatar } from "./sources";
import { Marks } from "./frame";
import styles from "./wizard.module.css";

function formOn(page: Page, form: Form) {
  return (
    !page.paused_forms?.includes(form.id) &&
    (page.forms === "all" || page.forms.includes(form.id))
  );
}
type WaitingLead = {
  id: string;
  revision: number;
  name: string;
  form_id: string | null;
  received_at: string;
};
type Waiting = { total: number; leads: WaitingLead[] };

function WaitingLeads({
  page,
  forms,
  people,
}: {
  page: Page;
  forms: Form[];
  people: RoutingPerson[];
}) {
  const url = `/wizard/pages/${encodeURIComponent(page.page_id)}/waiting`;
  const [waiting, setWaiting] = useState<Waiting>();
  const [recipient, setRecipient] = useState<string | null>(
    page.routing?.mode === "one" ? (page.routing.people[0] ?? null) : null,
  );
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [saving, setSaving] = useState(false);
  const command = useRef("");
  const dialog = useRef<HTMLDialogElement>(null);
  useBackClose(open, () => dialog.current?.close());
  useEffect(() => {
    const control = new AbortController();
    void metaRequest<Waiting>(url, undefined, control.signal)
      .then(setWaiting)
      .catch(() => undefined);
    return () => control.abort();
  }, [url]);

  async function assign() {
    if (saving || !recipient || !waiting?.leads.length) return;
    setSaving(true);
    setError("");
    try {
      const { assigned } = await metaRequest<{ assigned: number }>(url, {
        person_id: recipient,
        command_id: command.current,
        leads: Object.fromEntries(
          waiting.leads.map((lead) => [lead.id, lead.revision]),
        ),
      });
      setStatus(`${amount(assigned, "lead")} assigned.`);
      setWaiting(await metaRequest<Waiting>(url));
      dialog.current?.close();
    } catch {
      setError(
        "Couldn’t assign these leads. Review the current list and try again.",
      );
      try {
        setWaiting(await metaRequest<Waiting>(url));
      } catch {
        /* Keep the last preview. */
      }
    } finally {
      setSaving(false);
    }
  }

  if (!waiting?.total)
    return status ? (
      <p role="status" className={styles.notice}>
        {status}
      </p>
    ) : null;
  const first = waiting.leads[0];
  const form = forms.find((item) => item.id === first?.form_id);
  const options = people.map((person) => ({
    key: person.person_id,
    label: person.name,
  }));
  const selected = options.find((option) => option.key === recipient);
  return (
    <>
      <div className={styles.waitingBanner}>
        <Bell size={18} aria-hidden="true" />
        <span>
          <b>
            {amount(waiting.total, "saved lead")} need
            {waiting.total === 1 ? "s" : ""} a person.
          </b>
          {first && (
            <>
              {" "}
              Latest {form && `from ${form.name} · `}
              {dateText(first.received_at, true)}.
            </>
          )}
        </span>
        <button
          className={styles.secondary}
          type="button"
          onClick={() => {
            command.current = crypto.randomUUID();
            setError("");
            dialog.current?.showModal();
            setOpen(true);
          }}
        >
          Review {amount(waiting.total, "lead")}
        </button>
      </div>
      <dialog
        className={styles.drawer}
        ref={dialog}
        aria-label="Assign saved leads"
        onClose={() => setOpen(false)}
        onPointerDown={(event) => {
          if (event.target === event.currentTarget && !saving)
            dialog.current?.close();
        }}
      >
        <div className={styles.drawerHeader}>
          <h2>Assign saved leads</h2>
          <button
            className={styles.iconButton}
            type="button"
            aria-label="Close saved leads"
            disabled={saving}
            onClick={() => dialog.current?.close()}
          >
            <X size={18} />
          </button>
        </div>
        <div className={styles.drawerBody}>
          {waiting.total > waiting.leads.length && (
            <p>Showing the next {amount(waiting.leads.length, "lead")}.</p>
          )}
          <ul className={styles.questions}>
            {waiting.leads.map((lead) => (
              <li key={lead.id}>
                <b>{displayName(lead.name)}</b>
                <small>{dateText(lead.received_at, true)}</small>
              </li>
            ))}
          </ul>
          <Picker
            title="Salesperson for saved leads"
            label="Give these leads to"
            value={recipient}
            placeholder="Pick a salesperson"
            options={options}
            mode="inline"
            onChange={(id) => {
              command.current = crypto.randomUUID();
              setRecipient(id);
            }}
          />
          {error && <p role="alert">{error}</p>}
        </div>
        <footer className={styles.drawerFooter}>
          {selected && (
            <p>
              {selected.label} will get these{" "}
              {amount(waiting.leads.length, "lead")}.
            </p>
          )}
          <button
            className={styles.primary}
            type="button"
            disabled={!selected || saving}
            onClick={() => void assign()}
          >
            {saving
              ? "Assigning…"
              : `Assign ${amount(waiting.leads.length, "lead")}`}
          </button>
        </footer>
      </dialog>
    </>
  );
}

export function ManagePage({
  page,
  forms,
  people,
  change,
}: {
  page: Page;
  forms: Form[];
  people: RoutingPerson[];
  change: () => void;
}) {
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<"sending" | "active" | "old" | "all">(
    "sending",
  );
  const [override, setOverride] = useState<Record<string, boolean>>({});
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState(false);
  const test = useRef<HTMLDialogElement>(null);
  const [testOpen, setTestOpen] = useState(false);
  useBackClose(testOpen, () => test.current?.close());
  const [last, setLast] = useState<{ form: Form; before: boolean }>();
  const busy = useRef(false);
  const sending = (form: Form) =>
    !page.paused && (override[form.id] ?? formOn(page, form));
  const names = new Map(
    people.map((person) => [person.person_id, person.name]),
  );
  const named = (ids: string[]) =>
    ids.map((id) => names.get(id) ?? "Unavailable salesperson").join(", ");
  const route = page.routing;
  const who =
    route?.mode === "forms"
      ? "A different person per form"
      : route
        ? named(route.people)
        : "Your current lead rules";
  const sendingForms = forms.filter(
    (form) => form.status === "ACTIVE" && sending(form),
  );
  const activeCount = forms.filter((form) => form.status === "ACTIVE").length;
  const latest = [...forms]
    .filter((form) => form.last_lead_at)
    .sort(
      (a, b) => Date.parse(b.last_lead_at!) - Date.parse(a.last_lead_at!),
    )[0];
  const leadsThisWeek = forms.reduce((total, form) => total + form.leads_7, 0);
  const rows = [...forms]
    .filter((form) => {
      if (
        !`${form.name} ${form.id}`
          .toLowerCase()
          .includes(query.toLowerCase().trim())
      )
        return false;
      if (tab === "sending") return form.status === "ACTIVE" && sending(form);
      if (tab === "active") return form.status === "ACTIVE" && !sending(form);
      if (tab === "old") return form.status !== "ACTIVE";
      return true;
    })
    .sort(
      (a, b) =>
        Date.parse(b.created_time ?? "1970-01-01") -
        Date.parse(a.created_time ?? "1970-01-01"),
    );

  async function setSending(form: Form, next: boolean, undo = false) {
    if (busy.current) return;
    busy.current = true;
    setError("");
    try {
      await metaRequest(
        `/wizard/pages/${encodeURIComponent(page.page_id)}/forms/${encodeURIComponent(form.id)}/delivery`,
        { enabled: next },
      );
      setOverride((previous) => ({ ...previous, [form.id]: next }));
      setLast(undo ? undefined : { form, before: !next });
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "Couldn’t save the form.",
      );
    } finally {
      busy.current = false;
    }
  }
  return (
    <>
      <p className={styles.helper}>
        <Link href="/settings/sources">Lead sources</Link> › {page.name}
      </p>
      <div className={styles.manageTitle}>
        <PageAvatar page={page} size={64} />
        <div>
          <h1 className={styles.connectedTitle}>
            {page.name}{" "}
            <span className={styles.good}>
              {page.paused ? "Paused" : "Live"}
            </span>
          </h1>
          <p className={styles.doneMeta}>
            <Marks size={15} /> Meta Lead Ads
            {connectedBy(page) && ` · Connected by ${connectedBy(page)}`}
            {page.picked_at && ` on ${dateText(page.picked_at, true)}`}
          </p>
        </div>
        <button
          className={styles.secondary}
          type="button"
          disabled={!sendingForms.length}
          onClick={() => {
            test.current?.showModal();
            setTestOpen(true);
          }}
        >
          <Send size={16} /> Send a test lead
        </button>
      </div>
      <dialog
        ref={test}
        className={styles.exitDialog}
        aria-label="Check your connection"
        onClose={() => setTestOpen(false)}
        onPointerDown={(event) => {
          if (event.target === event.currentTarget) test.current?.close();
        }}
      >
        <button
          className={styles.iconButton}
          type="button"
          aria-label="Close test lead"
          onClick={() => test.current?.close()}
        >
          <X size={18} />
        </button>
        <TestLead page={page} eligible={sendingForms} pickerInline />
      </dialog>
      <div className={styles.manageStats}>
        <div>
          <small>{latest ? `Last lead · ${latest.name}` : "Last lead"}</small>
          <b>{recent(latest?.last_lead_at ?? null)}</b>
        </div>
        <div>
          <small>Leads in the last 7 days</small>
          <b>{leadsThisWeek}</b>
        </div>
        <div>
          <small>Forms sending leads</small>
          <b>{sendingForms.length}</b> <small>of {forms.length} forms</small>
        </div>
        <div>
          <small>Delivery problems</small>
          <b>{page.problem ? "Needs attention" : "0"}</b>
        </div>
      </div>
      <WaitingLeads page={page} forms={forms} people={people} />
      {page.problem && (
        <p role="alert" className={styles.notice}>
          {page.problem}
        </p>
      )}
      {error && (
        <p role="alert" className={styles.notice}>
          {error}
        </p>
      )}
      {last && (
        <div role="status" className={styles.notice}>
          {last.form.name}{" "}
          {last.before ? "turned off. New leads wait for you." : "turned on."}
          <button
            type="button"
            className={styles.secondary}
            onClick={() => void setSending(last.form, last.before, true)}
          >
            Undo
          </button>
        </div>
      )}
      <div className={styles.manageGrid}>
        <section className={styles.panel}>
          <div className={styles.manageHeader}>
            <h2>Forms</h2>
            <label className={styles.field}>
              <Search size={16} />
              <input
                type="search"
                aria-label="Search forms"
                placeholder="Search forms"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
          </div>
          <div className={styles.manageTabs}>
            {(
              [
                ["sending", `Sending · ${sendingForms.length}`],
                [
                  "active",
                  `Active on Facebook, not sending · ${activeCount - sendingForms.length}`,
                ],
                ["old", `Old or paused · ${forms.length - activeCount}`],
                ["all", `All forms · ${forms.length}`],
              ] as const
            ).map(([key, label]) => (
              <button
                type="button"
                key={key}
                aria-pressed={tab === key}
                onClick={() => {
                  setTab(key);
                  setExpanded(false);
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <div className={styles.manageTable}>
            <div className={styles.manageColumns}>
              <span>Form</span>
              <span>Made</span>
              <span>Last lead</span>
              <span>7 days</span>
              <span>Delivery</span>
            </div>
            {(expanded ? rows : rows.slice(0, 8)).map((form) => (
              <div className={styles.manageRow} key={form.id}>
                <span>
                  <b>{form.name}</b>
                  <small>
                    ID …{form.id.slice(-4)}
                    {form.status !== "ACTIVE" &&
                      ` · ${form.status.toLowerCase()}`}
                    {route?.mode === "forms" &&
                      (route.by_form[form.id]
                        ? ` · ${named([route.by_form[form.id]])}`
                        : " · Waiting for a salesperson")}
                  </small>
                </span>
                <span>
                  {dateText(form.created_time, true) ?? "Date unavailable"}
                </span>
                <span>{recent(form.last_lead_at)}</span>
                <span aria-label={`${amount(form.leads_7, "lead")} in 7 days`}>
                  {form.leads_7}
                </span>
                <button
                  type="button"
                  className={styles.secondary}
                  disabled={
                    form.status !== "ACTIVE" ||
                    page.paused ||
                    (!sending(form) &&
                      route?.mode === "forms" &&
                      !route.by_form[form.id])
                  }
                  onClick={() => void setSending(form, !sending(form))}
                >
                  {sending(form) ? "Turn off" : "Turn on"}
                </button>
                <FormActions page={page} form={form} />
              </div>
            ))}
            {!expanded && rows.length > 8 && (
              <button
                type="button"
                className={styles.showMore}
                onClick={() => setExpanded(true)}
              >
                Show all {rows.length}
              </button>
            )}
            {!rows.length && (
              <p className={styles.panelText}>No forms match this view.</p>
            )}
          </div>
        </section>
        <aside>
          <section className={styles.flow}>
            <div className={styles.manageHeader}>
              <h2>Who gets leads</h2>
              <button
                type="button"
                className={styles.secondary}
                onClick={change}
              >
                <SlidersHorizontal size={16} />
                Change
              </button>
            </div>
            <p className={styles.helper}>{who}</p>
            {route?.mode === "team" && (
              <p className={styles.helper}>
                {route.shares.length
                  ? "Each salesperson gets the share you set."
                  : "Salespeople take turns as they’re available."}
              </p>
            )}
          </section>
          <section className={styles.flow}>
            <h2>Recent activity</h2>
            <ol>
              <li>
                <Clock size={16} />
                <span>
                  {latest?.last_lead_at
                    ? `${latest.name} · last lead ${recent(latest.last_lead_at).toLowerCase()}`
                    : "Waiting for the first lead"}
                </span>
              </li>
              <li>
                <Inbox size={16} />
                <span>
                  {amount(leadsThisWeek, "lead")} received in the last 7 days
                </span>
              </li>
            </ol>
          </section>
          <Link className={styles.secondary} href={stepHref("source")}>
            Connect another source
          </Link>
        </aside>
      </div>
    </>
  );
}
