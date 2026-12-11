import Link from "next/link";
import {
  Check,
  Circle,
  ClipboardList,
  Clock,
  Inbox,
  Info,
  Smartphone,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Picker } from "../ui/picker";
import {
  followTest,
  startTest,
  type TestResult,
} from "../settings/connected-apps-client";
import {
  amount,
  connectedBy,
  dateText,
  stepHref,
  type Form,
  type Page,
} from "./data";
import type { PlanChoice } from "./plan";
import { Marks } from "./frame";
import { PageBadge } from "./sources";
import { metaRequest } from "../organisation/setup/meta-client";
import styles from "./wizard.module.css";

export function Review({
  page,
  picked,
  total,
  routes = "Your current lead rules",
  mode,
  shares,
  all = false,
  recipients = {},
  testForm,
  setTestForm,
}: {
  page: Page;
  picked: Form[];
  total: number;
  routes?: string;
  mode?: PlanChoice;
  shares?: boolean;
  all?: boolean;
  recipients?: Record<string, string>;
  testForm?: string;
  setTestForm?: (id: string) => void;
}) {
  const routingDetail =
    mode === "forms"
      ? "Each chosen form goes to the salesperson listed below."
      : mode === "team"
        ? shares
          ? "Your team shares leads by the percentages you set."
          : "Your chosen salespeople take turns."
        : mode === "one"
          ? "All leads from the selected forms go to this salesperson."
          : "Your workspace’s current lead rules decide who gets each lead.";
  const [editTest, setEditTest] = useState(false);
  const other = Math.max(0, total - picked.length);
  return (
    <>
      <PageBadge page={page} />
      <h1>Check, then connect</h1>
      <p className={styles.helper}>
        This is what happens once you connect. Change anything here.
      </p>
      <div className={styles.reviewGrid}>
        <dl className={styles.panel}>
          <div className={styles.reviewRow}>
            <dt>Page</dt>
            <dd>
              <b>{page.name}</b>
              <small>Lead forms from this Facebook Page.</small>
            </dd>
            <Link href={stepHref("page")}>
              Change<span className={styles.srOnly}> Page</span>
            </Link>
          </div>
          <div className={styles.reviewRow}>
            <dt>Who gets leads</dt>
            <dd>
              <b>{routes}</b>
              <small>{routingDetail}</small>
            </dd>
            <Link href={stepHref("plan")}>
              Change<span className={styles.srOnly}> who gets leads</span>
            </Link>
          </div>
          <div className={styles.reviewRow}>
            <dt>Forms</dt>
            <dd>
              <b>
                {all
                  ? "All forms, now and later"
                  : `${amount(picked.length, "form")} ready to connect`}
              </b>
              <div className={styles.pills}>
                {picked.slice(0, 5).map((form) => (
                  <span key={form.id}>
                    {form.name}
                    {recipients[form.id] && ` → ${recipients[form.id]}`}
                  </span>
                ))}
                {picked.length > 5 && <span>+{picked.length - 5} more</span>}
              </div>
            </dd>
            <Link href={stepHref(all ? "plan" : "forms")}>
              Change<span className={styles.srOnly}> forms</span>
            </Link>
          </div>
          <div className={styles.reviewRow}>
            <dt>Other forms</dt>
            <dd>
              <b>
                {all
                  ? "New forms follow the same plan"
                  : "Their leads wait for you to assign"}
              </b>
              <small>
                {all
                  ? "Forms you make later send leads automatically."
                  : other
                    ? `New leads from the other ${amount(other, "form")} and from forms made later wait for you.`
                    : "New leads from forms made later wait for you."}
              </small>
            </dd>
            <Link href={stepHref("plan")}>
              Change
              <span className={styles.srOnly}> which forms send leads</span>
            </Link>
          </div>
          <div className={styles.reviewRow}>
            <dt>Older leads</dt>
            <dd>
              <b>Kept for your review</b>
              <small>
                Bring in older leads when you’re ready from Lead sources.
              </small>
            </dd>
            <Link
              href="/settings/sources"
              aria-label="Change how older leads are brought in"
            >
              Change
            </Link>
          </div>
          <div className={styles.reviewRow}>
            <dt>Test lead</dt>
            <dd>
              <b>
                {picked.find((form) => form.id === testForm)?.name ??
                  "Send one after connecting"}
              </b>
              <small>
                Choose an active form to check that Sales X-Ray receives it.
                It’s marked TEST.
              </small>
            </dd>
            <button
              className={styles.changeButton}
              type="button"
              aria-expanded={editTest}
              onClick={() => setEditTest(!editTest)}
            >
              Change<span className={styles.srOnly}> test lead form</span>
            </button>
            {editTest && setTestForm && (
              <div className={styles.reviewChoice}>
                <Picker
                  title="Form for test lead"
                  label="Test form"
                  value={testForm ?? null}
                  all={{ label: "Choose after connecting" }}
                  options={picked.map((form) => ({
                    key: form.id,
                    label: form.name,
                  }))}
                  onChange={(id) => {
                    setTestForm(id ?? "");
                    setEditTest(false);
                  }}
                  mode="float"
                />
              </div>
            )}
          </div>
        </dl>
        <aside>
          <div className={styles.flow}>
            <h2>How a new lead will travel</h2>
            <ol>
              <li>
                <Marks size={15} />
                <span>
                  <b>Someone fills a form in your ad</b>
                  <small>On Facebook or Instagram</small>
                </span>
              </li>
              <li>
                <ClipboardList size={18} />
                <span>
                  <b>
                    {all
                      ? "Any form on this Page"
                      : `One of your ${amount(picked.length, "selected form")}`}
                  </b>
                  <small>
                    {all
                      ? "Forms you make later also send leads"
                      : "Other forms wait for you"}
                  </small>
                </span>
              </li>
              <li>
                <Inbox size={18} />
                <span>
                  <b>Sales X-Ray receives it</b>
                  <small>It appears in Leads</small>
                </span>
              </li>
              <li>
                <Smartphone size={18} />
                <span>
                  <b>{mode ? routes : "Your lead rules take over"}</b>
                  <small>{routingDetail}</small>
                </span>
              </li>
            </ol>
          </div>
          <p className={styles.notice}>
            <Info size={18} />
            Your ads keep running as before on Facebook and Instagram.
          </p>
        </aside>
      </div>
    </>
  );
}

export function TestLead({
  page,
  eligible,
  onResult,
  confirmOnly = false,
  pickerInline = false,
  initialForm,
}: {
  page: Page;
  eligible: Form[];
  onResult?: (result: TestResult) => void;
  confirmOnly?: boolean;
  pickerInline?: boolean;
  initialForm?: string;
}) {
  const [selected, setSelected] = useState(initialForm ?? "");
  const form = eligible.some((item) => item.id === selected)
    ? selected
    : eligible[0]?.id;
  const [result, setResult] = useState<TestResult>();
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const busy = useRef(false);
  const testId = result?.status === "waiting" ? result.testId : null;
  useEffect(() => {
    if (!testId) return;
    const control = new AbortController();
    const timer = setTimeout(() => {
      followTest(testId, control.signal)
        .then((next) => {
          if (!control.signal.aborted) {
            setResult({ ...next });
            onResult?.(next);
          }
        })
        .catch(() => {
          if (!control.signal.aborted) {
            setResult(undefined);
            setError(
              "Couldn’t check the test lead. Look in Leads to see if it arrived.",
            );
          }
        });
    }, 2000);
    return () => {
      clearTimeout(timer);
      control.abort();
    };
  }, [testId, result, onResult]);

  async function send() {
    if (!page.active || !form || busy.current || testId) return;
    busy.current = true;
    setSending(true);
    setError("");
    setResult(undefined);
    try {
      const next = await startTest("meta_leads", {
        pageId: page.page_id,
        formId: form,
        wizard: true,
      });
      setResult(next);
      onResult?.(next);
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Couldn’t send the test lead.",
      );
    } finally {
      setSending(false);
      busy.current = false;
    }
  }
  return (
    <div className={styles.test}>
      <h2>{confirmOnly ? "Send a test lead?" : "Check your connection"}</h2>
      <p>
        Facebook sends a lead marked TEST to Sales X-Ray. It won’t use a
        salesperson’s turn.
      </p>
      <div className={styles.testActions}>
        {!confirmOnly && (
          <Picker
            title="Form for test lead"
            ariaLabel="Form for test lead"
            value={form ?? null}
            options={eligible.map((item) => ({
              key: item.id,
              label: item.name,
            }))}
            disabled={sending || !!testId || !form}
            placeholder="No active forms"
            onChange={(value) => setSelected(value ?? "")}
            mode={pickerInline ? "inline" : "float"}
          />
        )}
        <button
          className={styles.secondary}
          type="button"
          disabled={sending || !!testId || !form}
          onClick={() => void send()}
        >
          {sending || testId ? "Testing…" : "Send a test lead"}
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {result && (
        <p role="status" data-result={result.status}>
          {result.words}
        </p>
      )}
    </div>
  );
}

export function Done({
  page,
  eligible,
  initialForm,
}: {
  page: Page;
  eligible: Form[];
  initialForm?: string;
}) {
  const [result, setResult] = useState<TestResult>();
  const [paused, setPaused] = useState(!!page.paused);
  const [saving, setSaving] = useState(false);
  const [pauseError, setPauseError] = useState("");
  const [changed, setChanged] = useState(false);
  async function togglePause() {
    if (saving) return;
    setSaving(true);
    setPauseError("");
    try {
      await metaRequest(
        `/wizard/pages/${encodeURIComponent(page.page_id)}/delivery`,
        { enabled: paused },
      );
      setPaused(!paused);
      setChanged(true);
    } catch {
      setPauseError("Couldn’t change lead delivery. Try again.");
    } finally {
      setSaving(false);
    }
  }
  return (
    <>
      <PageBadge page={page} />
      <h1 className={styles.connectedTitle}>
        <span className={styles.connectedIcon}>
          <Check size={22} strokeWidth={2.5} />
        </span>
        {page.name} is connected
      </h1>
      <p className={styles.doneMeta}>
        <span className={styles.good}>
          <span className={styles.liveDot} />
          {paused
            ? "Paused"
            : `Live · ${amount(changed ? eligible.length : page.forms_sending, "form")}`}
        </span>{" "}
        {page.picked_at && (
          <span>
            Connected {dateText(page.picked_at, true)}
            {connectedBy(page) && ` by ${connectedBy(page)}`}
          </span>
        )}
        <Link
          href={`${stepHref("manage")}?page=${encodeURIComponent(page.page_id)}`}
        >
          Manage this Page
        </Link>
      </p>
      <div className={styles.reviewGrid}>
        <section className={styles.timeline}>
          <h2>What happens next</h2>
          <ol>
            <li>
              <Check size={18} aria-hidden="true" />
              <span>
                <b>Connected</b>
                <small>New leads from your selected forms can come in.</small>
              </span>
              {page.picked_at && (
                <small>{dateText(page.picked_at, true)}</small>
              )}
            </li>
            <li>
              {result?.status === "passed" ? (
                <Check size={18} aria-hidden="true" />
              ) : (
                <span className={styles.pending}>
                  <ClipboardList size={15} />
                </span>
              )}
              <span>
                <b>
                  {result?.status === "passed"
                    ? "Test lead received"
                    : "Check with a test lead"}
                </b>
                <small>
                  {result?.status === "passed"
                    ? "Sales X-Ray received the test from Facebook."
                    : "Send a test when you’re ready."}
                </small>
              </span>
            </li>
            <li>
              <span className={styles.pending}>
                <Clock size={15} />
              </span>
              <span>
                <b>
                  {page.last_lead_at
                    ? "Receiving real leads"
                    : "Waiting for the first real lead"}
                </b>
                <small>
                  {eligible.reduce((sum, form) => sum + form.leads_7, 0) > 0
                    ? `Last week: ${amount(
                        eligible.reduce((sum, form) => sum + form.leads_7, 0),
                        "lead",
                      )} from these forms.`
                    : "When a real lead comes in, your lead rules decide who gets it."}
                </small>
              </span>
            </li>
            <li>
              <span className={styles.pending}>
                <Circle size={12} />
              </span>
              <span>
                <b>The salesperson can follow up</b>
                <small>They’ll find the lead in Sales X-Ray.</small>
              </span>
            </li>
          </ol>
          <div className={styles.older}>
            <Inbox size={20} />
            <span>
              <b>Older leads wait for you</b>
              <small>Choose whether to bring them in from Lead sources.</small>
            </span>
            <Link className={styles.secondary} href="/settings/sources">
              Review
            </Link>
          </div>
        </section>
        <aside>
          <section className={styles.flow}>
            <div className={styles.manageHeader}>
              <h2>What’s set up</h2>
              <Link href={stepHref("plan")}>Edit</Link>
            </div>
            <dl className={styles.setupDetails}>
              <dt>Who gets leads</dt>
              <dd>
                {page.routing?.mode === "forms"
                  ? "A salesperson for each form"
                  : page.routing?.mode === "team"
                    ? "Your team"
                    : page.routing?.mode === "one"
                      ? "One salesperson"
                      : "Your workspace’s lead rules"}
              </dd>
              <dt>Forms</dt>
              <dd>
                {paused
                  ? "Paused"
                  : `${amount(eligible.length, "form")} sending leads`}
              </dd>
              <dt>New forms</dt>
              <dd>
                {page.forms === "all"
                  ? "Follow the same plan"
                  : "Wait for you to assign"}
              </dd>
            </dl>
            <div className={styles.pause}>
              <button
                className={styles.secondary}
                type="button"
                disabled={saving}
                onClick={() => void togglePause()}
              >
                {paused ? "Resume leads" : "Pause leads"}
              </button>
              <small>
                {pauseError ||
                  (paused
                    ? "New leads wait for you to assign."
                    : "Paused leads wait for you. Nothing is lost.")}
              </small>
            </div>
          </section>
          <TestLead
            page={page}
            eligible={eligible}
            onResult={setResult}
            initialForm={initialForm}
          />
        </aside>
      </div>
    </>
  );
}
