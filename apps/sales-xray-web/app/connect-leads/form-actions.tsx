import {
  Clipboard,
  Ellipsis,
  ExternalLink,
  FileText,
  FlaskConical,
  ShieldCheck,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useBackClose } from "@ac/ui/kit/back-close";

import { metaRequest } from "../organisation/setup/meta-client";
import { dateText, formsFor, recent, type Form, type Page } from "./data";
import { TestLead } from "./results";
import styles from "./wizard.module.css";

type Action = "preview" | "verify" | "test";
type Verification = { subscribed: boolean; last_lead_at: string | null };
const openInMeta = (page: Page) =>
  `https://business.facebook.com/latest/instant_forms?asset_id=${encodeURIComponent(page.page_id)}`;

export function FormActions({ page, form }: { page: Page; form: Form }) {
  const [action, setAction] = useState<Action | null>(null);
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState("");
  const [verification, setVerification] = useState<Verification>();
  const [error, setError] = useState("");
  const [questions, setQuestions] = useState(form.questions);
  const [retrying, setRetrying] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menuItems = useRef<HTMLDivElement>(null);
  useBackClose(open, () => {
    setOpen(false);
    trigger.current?.focus();
  });
  useBackClose(!!action, () => dialogRef.current?.close());
  useEffect(() => {
    const items = menuItems.current;
    const anchor = trigger.current;
    if (!open || !items || !anchor) return;
    items.showPopover?.();
    const positionMenu = (event?: Event) => {
      if (event?.target instanceof Node && items.contains(event.target)) return;
      const box = anchor.getBoundingClientRect();
      const scrollArea = anchor
        .closest(`.${styles.scroll}`)
        ?.getBoundingClientRect();
      if (
        box.bottom <= (scrollArea?.top ?? 0) ||
        box.top >= (scrollArea?.bottom ?? window.innerHeight)
      ) {
        setOpen(false);
        return;
      }
      const below = window.innerHeight - box.bottom - 8;
      items.style.top = `${
        items.offsetHeight > below && box.top > below
          ? Math.max(8, box.top - items.offsetHeight - 4)
          : box.bottom + 4
      }px`;
      items.style.left = `${Math.max(8, box.right - items.offsetWidth)}px`;
    };
    positionMenu();
    window.addEventListener("scroll", positionMenu, true);
    window.addEventListener("resize", positionMenu);
    return () => {
      window.removeEventListener("scroll", positionMenu, true);
      window.removeEventListener("resize", positionMenu);
    };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  useEffect(() => {
    if (!action) return;
    const dialog = dialogRef.current;
    if (!dialog?.open) dialog?.showModal();
  }, [action]);
  useEffect(() => {
    if (action !== "verify") return;
    const control = new AbortController();
    metaRequest<Verification>(
      `/wizard/pages/${encodeURIComponent(page.page_id)}/forms/${encodeURIComponent(form.id)}/verify`,
      undefined,
      control.signal,
    )
      .then((value) => {
        if (!control.signal.aborted) setVerification(value);
      })
      .catch((failure) => {
        if (!control.signal.aborted)
          setError(
            failure instanceof Error
              ? failure.message
              : "Couldn’t check this form.",
          );
      });
    return () => control.abort();
  }, [action, form.id, page.page_id]);

  function show(next: Action) {
    setVerification(undefined);
    setError("");
    setOpen(false);
    setAction(next);
  }

  async function retryQuestions() {
    if (retrying) return;
    setRetrying(true);
    setError("");
    try {
      const current = (await formsFor(page.page_id, undefined, true)).find(
        (item) => item.id === form.id,
      );
      setQuestions(current?.questions ?? []);
    } catch {
      setError(
        "Couldn’t read the questions from Facebook. Try again in a moment.",
      );
    } finally {
      setRetrying(false);
    }
  }

  async function copy() {
    setOpen(false);
    try {
      await navigator.clipboard.writeText(form.id);
      setCopied("Form ID copied");
    } catch {
      setCopied(`Form ID ${form.id}`);
    }
    trigger.current?.focus();
  }

  return (
    <div
      ref={menu}
      className={styles.formActions}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          setOpen(false);
          trigger.current?.focus();
        }
      }}
    >
      <button
        ref={trigger}
        type="button"
        className={styles.iconButton}
        aria-label={`Actions for ${form.name}`}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Ellipsis size={19} />
      </button>
      {open && (
        <div className={styles.actionMenu} ref={menuItems} popover="manual">
          <b>{form.name}</b>
          <button type="button" onClick={() => show("preview")}>
            <FileText size={16} />
            Preview fields
          </button>
          <button
            type="button"
            onClick={() => show("verify")}
            title="Checks it can send leads to Sales X-Ray"
          >
            <ShieldCheck size={16} />
            Verify this form
          </button>
          <button
            type="button"
            disabled={!page.active || form.status !== "ACTIVE"}
            onClick={() => show("test")}
          >
            <FlaskConical size={16} />
            Send a test lead
          </button>
          <a href={openInMeta(page)} target="_blank" rel="noreferrer">
            <ExternalLink size={16} />
            Open in Meta
          </a>
          <button type="button" onClick={() => void copy()}>
            <Clipboard size={16} />
            Copy form ID
          </button>
        </div>
      )}
      {copied && (
        <span className={styles.copyStatus} role="status">
          {copied}
        </span>
      )}
      {action && (
        <dialog
          className={styles.drawer}
          ref={dialogRef}
          aria-label={form.name}
          onPointerDown={(event) => {
            if (event.target === event.currentTarget)
              dialogRef.current?.close();
          }}
          onClose={() => {
            setAction(null);
            trigger.current?.focus();
          }}
        >
          <div className={styles.drawerHeader}>
            <span className={styles.good}>
              {form.status === "ACTIVE"
                ? "Active on Facebook"
                : form.status.toLowerCase()}
            </span>
            <button
              type="button"
              className={styles.iconButton}
              aria-label="Close form details"
              onClick={() => dialogRef.current?.close()}
            >
              <X size={20} />
            </button>
          </div>
          <div className={styles.drawerBody}>
            <h2>{form.name}</h2>
            <p className={styles.helper}>
              ID {form.id}
              {form.created_time &&
                ` · Made ${dateText(form.created_time, true)}`}
            </p>
            {action === "preview" && (
              <>
                <div className={styles.stats}>
                  <span>
                    <b>{form.leads_7}</b>
                    <small>leads in 7 days</small>
                  </span>
                  <span>
                    <b>{recent(form.last_lead_at)}</b>
                    <small>last lead</small>
                  </span>
                  <span>
                    <b>{form.leads_30}</b>
                    <small>leads in 30 days</small>
                  </span>
                </div>
                <h2 className={styles.planHeading}>Questions on this form</h2>
                {questions.length ? (
                  <ul className={styles.questions}>
                    {questions.map((question, index) => (
                      <li key={`${question.key}-${index}`}>
                        <b>{question.label || question.key || "Question"}</b>
                        <small>
                          {question.type.replaceAll("_", " ").toLowerCase()}
                        </small>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div className={styles.notice}>
                    <p>
                      {error ||
                        "The questions aren’t available yet. You can try again."}
                    </p>
                    <button
                      type="button"
                      className={styles.secondary}
                      disabled={retrying}
                      onClick={() => void retryQuestions()}
                    >
                      {retrying ? "Checking…" : "Try again"}
                    </button>
                  </div>
                )}
                <h2 className={styles.planHeading}>Delivery checks</h2>
                <ul className={styles.questions}>
                  <li>
                    <b>
                      {questions.some(
                        (question) =>
                          /PHONE|MOBILE/i.test(question.type) ||
                          /phone/i.test(question.key),
                      )
                        ? "Asks for a phone number"
                        : "Phone number field not confirmed"}
                    </b>
                  </li>
                  <li>
                    <b>
                      {form.status === "ACTIVE"
                        ? "Form is active on Facebook"
                        : "Form is inactive on Facebook"}
                    </b>
                  </li>
                  <li>
                    <b>
                      {form.last_lead_at
                        ? `Last lead ${recent(form.last_lead_at).toLowerCase()}`
                        : "No delivered lead recorded"}
                    </b>
                  </li>
                </ul>
              </>
            )}
            {action === "verify" && (
              <>
                <h2 className={styles.planHeading}>
                  Can this form send leads?
                </h2>
                {error ? (
                  <p role="alert">{error}</p>
                ) : verification ? (
                  <div role="status">
                    <p>
                      {verification.subscribed
                        ? "Facebook lists Sales X-Ray as receiving leads from this Page."
                        : "This Page isn’t set up to send leads to Sales X-Ray yet."}
                    </p>
                    <p>
                      Last delivery:{" "}
                      {verification.last_lead_at
                        ? dateText(verification.last_lead_at, true)
                        : "No real lead yet"}
                    </p>
                  </div>
                ) : (
                  <p role="status">Checking Leads access on Facebook…</p>
                )}
              </>
            )}
          </div>
          <footer className={styles.drawerFooter}>
            {action === "test" && (
              <TestLead page={page} eligible={[form]} confirmOnly />
            )}
            {action === "preview" && (
              <>
                <p>
                  {page.active && form.status === "ACTIVE"
                    ? "Sales X-Ray receives a lead marked TEST. It won’t use a salesperson’s turn."
                    : "You can send a test lead once the Page is connected and this form is active."}
                </p>
                <button
                  type="button"
                  className={styles.primary}
                  disabled={!page.active || form.status !== "ACTIVE"}
                  onClick={() => show("test")}
                >
                  Send a test lead
                </button>
              </>
            )}
            <a
              className={styles.secondary}
              href={openInMeta(page)}
              target="_blank"
              rel="noreferrer"
            >
              Open in Meta <ExternalLink size={15} />
            </a>
          </footer>
        </dialog>
      )}
    </div>
  );
}
