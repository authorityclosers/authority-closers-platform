"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Info } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { can } from "../organisation/roles";
import { useWorkspaceAccess } from "../workspace-access";
import {
  amount,
  connect,
  formsFor,
  initialForms,
  pages,
  readDraft,
  saveDraft,
  stepHref,
  type Catalogue,
  type Draft,
  type Form,
  type Step,
} from "./data";
import { FormPicker } from "./forms";
import { Footer, Frame } from "./frame";
import { Done, Review } from "./results";
import { PagePicker, Sources } from "./sources";
import styles from "./wizard.module.css";

const back: Partial<Record<Step, Step>> = {
  page: "source",
  forms: "page",
  review: "forms",
};
const returns: Record<string, string> = {
  apps: "/settings/apps",
  manage: "/settings/sources",
};

export function ConnectLeads({ children }: { children: ReactNode }) {
  const access = useWorkspaceAccess();
  const context = access?.context;
  const role = access?.workspaces?.find(
    (item) => item.tenant_id === context?.tenantId,
  )?.role;
  const params = useSearchParams();
  const from = returns[params.get("from") ?? ""] ?? "/leads";
  if (!context || !can(role, "leads.manage")) {
    const loading =
      !access || access.status === "loading" || access.status === "selecting";
    return (
      <Frame step="source" close={from}>
        <h1>Connect leads</h1>
        <p className={styles.helper}>
          {loading
            ? "Loading your workspace…"
            : "Ask someone who manages leads in this workspace to connect a Page."}
        </p>
        {!loading && !access?.authenticated && (
          <Link href="/login">Sign in</Link>
        )}
      </Frame>
    );
  }
  const key = `sx-meta-wizard:${context.tenantId}:${context.personId}`;
  return (
    <WorkspaceWizard
      key={key}
      storageKey={key}
      from={from}
      workspace={
        access?.workspaces?.find((item) => item.tenant_id === context.tenantId)
          ?.name
      }
    >
      {children}
    </WorkspaceWizard>
  );
}

function WorkspaceWizard({
  storageKey,
  from,
  workspace,
  children,
}: {
  storageKey: string;
  from: string;
  workspace?: string;
  children: ReactNode;
}) {
  const router = useRouter();
  const params = useSearchParams();
  const path = usePathname()?.replace(/\/$/, "") ?? "";
  const step = (path.split("/")[3] ?? "source") as Step;
  const [close] = useState(from);
  const [draft, setDraft] = useState<Draft | null>(() =>
    typeof window === "undefined" ? null : readDraft(storageKey),
  );
  const [catalogue, setCatalogue] = useState<Catalogue | null>(null);
  const [formList, setFormList] = useState<{ page: string; rows: Form[] }>();
  const [pageError, setPageError] = useState("");
  const [formsError, setFormsError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const ordered = [...(catalogue?.pages ?? [])].sort(
    (a, b) => Number(a.active) - Number(b.active) || b.leads_7 - a.leads_7,
  );
  const page =
    ordered.find((item) => item.page_id === draft?.page) ??
    (step === "page" ? ordered[0] : undefined);
  const pageId = page?.page_id;
  const needsForms = step === "forms" || step === "review" || step === "done";
  const forms = formList?.page === pageId ? formList?.rows : undefined;
  const selected =
    page && forms ? (draft?.forms ?? initialForms(page, forms)) : [];
  const picked =
    forms?.filter(
      (form) => form.status === "ACTIVE" && selected.includes(form.id),
    ) ?? [];

  useEffect(() => {
    const controller = new AbortController();
    pages(controller.signal)
      .then((next) => {
        if (!controller.signal.aborted) {
          setCatalogue(next);
          setPageError("");
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setPageError(
            error instanceof Error
              ? error.message
              : "Couldn’t load your Pages.",
          );
      });
    return () => controller.abort();
  }, [attempt]);

  useEffect(() => {
    if (!pageId || !needsForms) return;
    const controller = new AbortController();
    formsFor(
      pageId,
      AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]),
    )
      .then((rows) => {
        if (!controller.signal.aborted) {
          setFormList({ page: pageId, rows });
          setFormsError("");
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setFormsError(
            error.name === "TimeoutError"
              ? "Facebook took too long to answer."
              : "Couldn’t load the forms for this Page.",
          );
      });
    return () => controller.abort();
  }, [needsForms, pageId, attempt]);

  function remember(next: Draft) {
    setDraft(next);
    saveDraft(storageKey, next);
  }

  function pick(id: string) {
    if (id !== draft?.page) remember({ page: id });
  }

  async function turnOn() {
    if (!pageId || !picked.length || writing.current) return;
    writing.current = true;
    setBusy(true);
    setSaveError("");
    try {
      await connect(
        pageId,
        picked.map((form) => form.id),
      );
      setCatalogue(
        (current) =>
          current && {
            ...current,
            pages: current.pages.map((item) =>
              item.page_id === pageId
                ? {
                    ...item,
                    active: true,
                    forms: picked.map((form) => form.id),
                    forms_sending: picked.length,
                  }
                : item,
            ),
          },
      );
      remember({
        page: pageId,
        forms: picked.map((form) => form.id),
        completed: true,
        testForm: draft?.testForm,
      });
      setAttempt((value) => value + 1);
      router.push(stepHref("done"));
    } catch (error) {
      setSaveError(
        error instanceof Error
          ? error.message
          : "Couldn’t connect this Page. Try again.",
      );
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  let body: ReactNode;
  let footer: ReactNode;
  if (step === "source") {
    body = (
      <Sources catalogue={catalogue} resume={!!draft && !draft.completed} />
    );
  } else if (pageError || (needsForms && formsError && !forms)) {
    body = (
      <>
        <h1>Couldn’t open this step</h1>
        <p role="alert">{pageError || formsError}</p>
        <button
          className={styles.secondary}
          type="button"
          onClick={() => {
            setPageError("");
            setFormsError("");
            setAttempt((value) => value + 1);
          }}
        >
          Try again
        </button>
      </>
    );
  } else if (!catalogue) {
    body = <h1>Loading your Pages…</h1>;
  } else if (step === "page") {
    body = (
      <PagePicker
        catalogue={catalogue}
        picked={pageId}
        pick={pick}
        outcome={params.get("meta")}
        workspace={workspace}
      />
    );
    footer = (
      <Footer
        label="Next: choose forms"
        disabled={!pageId}
        onNext={() => {
          if (!pageId) return;
          pick(pageId);
          router.push(stepHref("forms"));
        }}
      >
        <Info size={16} />
        You can review everything before turning on leads.
      </Footer>
    );
  } else if (!page) {
    body = (
      <>
        <h1>Choose a Page first</h1>
        <Link className={styles.secondary} href={stepHref("page")}>
          Choose a Page
        </Link>
      </>
    );
  } else if (!forms) {
    body = <h1>Loading this Page’s forms…</h1>;
  } else if (step === "forms") {
    body = (
      <FormPicker
        key={page.page_id}
        page={page}
        forms={forms}
        selected={selected}
        change={(ids) => remember({ ...draft, page: page.page_id, forms: ids })}
      />
    );
    footer = (
      <Footer
        label="Next: review"
        to={stepHref("review")}
        disabled={!picked.length}
      >
        <b>{amount(picked.length, "form")} selected</b>
        <span role="status">
          {picked.length
            ? `Leads from the other ${amount(forms.length - picked.length, "form")} wait for you to assign. Nothing is lost.`
            : "Pick at least one form to continue."}
        </span>
      </Footer>
    );
  } else if (step === "review") {
    body = (
      <>
        <Review
          page={page}
          picked={picked}
          total={forms.length}
          testForm={draft?.testForm}
          setTestForm={(id) =>
            remember({ ...draft, page: page.page_id, testForm: id })
          }
        />
        {saveError && (
          <p className={styles.notice} role="alert">
            {saveError}
          </p>
        )}
      </>
    );
    footer = (
      <Footer
        label={
          busy
            ? "Connecting…"
            : `Turn on leads from ${amount(picked.length, "form")}`
        }
        disabled={busy || !picked.length}
        onNext={() => void turnOn()}
      >
        <Info size={16} />
        Applies to new leads from the moment you connect.
      </Footer>
    );
  } else if (step === "done" && page.active) {
    body = (
      <Done
        page={page}
        initialForm={draft?.testForm}
        eligible={forms.filter(
          (form) =>
            form.status === "ACTIVE" &&
            (page.forms === "all" || page.forms.includes(form.id)),
        )}
      />
    );
    footer = (
      <Footer label="Go to Leads" to="/leads">
        <Link href={stepHref("source")}>Connect another source</Link>
      </Footer>
    );
  } else {
    body = (
      <>
        <h1>Review your choices first</h1>
        <Link className={styles.secondary} href={stepHref("review")}>
          Review setup
        </Link>
      </>
    );
  }
  return (
    <Frame
      step={step}
      close={close}
      back={back[step]}
      footer={footer}
      busy={busy}
    >
      {body}
      {children}
    </Frame>
  );
}
