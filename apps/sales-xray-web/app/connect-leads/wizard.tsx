"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Info } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { readRouting, type Routing } from "../leads/routing-client";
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
import { planFrom, RoutePlan, type Plan } from "./plan";
import { ManagePage } from "./manage";
import styles from "./wizard.module.css";

const back: Partial<Record<Step, Step>> = {
  page: "source",
  plan: "page",
  forms: "plan",
  review: "forms",
  manage: "page",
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
  const [routing, setRouting] = useState<Routing>();
  const [routingError, setRoutingError] = useState("");
  const [catalogue, setCatalogue] = useState<Catalogue | null>(null);
  const [formList, setFormList] = useState<{ page: string; rows: Form[] }>();
  const [pageError, setPageError] = useState("");
  const [formsError, setFormsError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const [refreshCount, setRefreshCount] = useState(0);
  const ordered = [...(catalogue?.pages ?? [])].sort(
    (a, b) => Number(a.active) - Number(b.active) || b.leads_7 - a.leads_7,
  );
  const requested = params.get("page");
  const page =
    (step === "manage" && requested
      ? ordered.find((item) => item.page_id === requested && item.active)
      : ordered.find((item) => item.page_id === draft?.page)) ??
    (step === "page" ? ordered[0] : undefined);
  const pageId = page?.page_id;
  const needsForms =
    step === "forms" ||
    step === "review" ||
    step === "done" ||
    step === "manage";
  const needsRouting =
    step === "plan" ||
    step === "forms" ||
    step === "review" ||
    step === "manage";
  const forms = formList?.page === pageId ? formList?.rows : undefined;
  const plan =
    page && routing
      ? planFrom(draft?.page === pageId ? draft : null, page, routing.revision)
      : undefined;
  const all =
    !!plan &&
    plan.mode !== "forms" &&
    (draft?.formScope === "all" ||
      (draft?.formScope === undefined &&
        (page?.active ? page.forms === "all" : !!draft?.plan)));
  const people = routing?.people ?? [];
  const selected =
    page && forms ? (draft?.forms ?? initialForms(page, forms)) : [];
  const picked =
    forms?.filter(
      (form) => form.status === "ACTIVE" && (all || selected.includes(form.id)),
    ) ?? [];
  const assignments = Object.fromEntries(
    picked.flatMap((form) => {
      const id = plan?.by_form[form.id];
      return id && people.some((person) => person.person_id === id)
        ? [[form.id, id]]
        : [];
    }),
  );
  const validPeople =
    !!plan?.people.length &&
    plan.people.every((id) => people.some((person) => person.person_id === id));
  const validRecipients =
    !!plan &&
    (plan.mode === "forms"
      ? picked.length === Object.keys(assignments).length
      : validPeople &&
        (!plan.shares.length ||
          plan.shares.reduce((a, b) => a + b, 0) === 100));
  const validPlan = (all || picked.length > 0) && validRecipients;
  const routeNames = plan?.people
    .map((id) => people.find((person) => person.person_id === id)?.name)
    .filter(Boolean);
  const missingAssignments = picked.length - Object.keys(assignments).length;
  const routingIssue = !validPeople
    ? plan?.mode === "team"
      ? "Choose at least one salesperson for the team."
      : "Choose a salesperson to continue."
    : "Set each person’s share so they add up to 100%.";
  const formIssue = !picked.length
    ? "Pick at least one form to continue."
    : plan?.mode === "forms"
      ? `Pick a salesperson for ${amount(missingAssignments, "form")} to continue.`
      : routingIssue;
  const routes =
    plan?.mode === "forms"
      ? "A salesperson for each form"
      : plan?.mode === "team"
        ? plan.shares.length
          ? "Your team shares leads"
          : "Your team takes turns"
        : routeNames?.join(", ") || "Choose a salesperson";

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
  }, [needsForms, pageId, attempt, refreshCount]);

  const hasPendingExplanation =
    forms?.some((form) => form.explanation_pending) ?? false;
  useEffect(() => {
    if (!hasPendingExplanation || step !== "forms" || refreshCount >= 4) return;
    const timer = setTimeout(() => setRefreshCount((count) => count + 1), 6000);
    return () => clearTimeout(timer);
  }, [hasPendingExplanation, refreshCount, step]);

  useEffect(() => {
    if (!needsRouting) return;
    const control = new AbortController();
    readRouting(control.signal)
      .then((value) => {
        if (!control.signal.aborted) {
          setRouting(value);
          setRoutingError("");
        }
      })
      .catch((error) => {
        if (!control.signal.aborted)
          setRoutingError(
            error instanceof Error
              ? error.message
              : "Couldn’t read the lead rules.",
          );
      });
    return () => control.abort();
  }, [needsRouting, attempt]);

  function updatePlan(value: Plan) {
    if (pageId)
      remember({
        ...draft,
        page: pageId,
        plan: value,
        formScope: all && value.mode !== "forms" ? "all" : "picked",
        completed: false,
      });
  }

  function remember(next: Draft) {
    setDraft(next);
    saveDraft(storageKey, next);
  }

  function pick(id: string) {
    if (id !== draft?.page || draft.completed) {
      setRefreshCount(0);
      remember({ page: id });
    }
  }

  async function turnOn() {
    if (!pageId || !plan || !validPlan || writing.current) return;
    writing.current = true;
    setBusy(true);
    setSaveError("");
    try {
      const choices = all ? "all" : picked.map((form) => form.id);
      const command = { ...plan, by_form: all ? {} : assignments };
      await connect(pageId, choices, command);
      setCatalogue(
        (current) =>
          current && {
            ...current,
            pages: current.pages.map((item) =>
              item.page_id === pageId
                ? {
                    ...item,
                    active: true,
                    forms: choices,
                    routing: command,
                    paused_forms: [],
                    paused: false,
                    forms_sending: picked.length,
                  }
                : item,
            ),
          },
      );
      remember({
        page: pageId,
        forms: picked.map((form) => form.id),
        plan: command,
        formScope: all ? "all" : "picked",
        testForm: draft?.testForm,
        completed: true,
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
  } else if (
    pageError ||
    (needsForms && formsError && !forms) ||
    (needsRouting && routingError)
  ) {
    body = (
      <>
        <h1>Couldn’t open this step</h1>
        <p role="alert">{pageError || formsError || routingError}</p>
        <button
          className={styles.secondary}
          type="button"
          onClick={() => {
            setPageError("");
            setFormsError("");
            setRoutingError("");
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
        label="Next: leads plan"
        disabled={!pageId}
        onNext={() => {
          if (!pageId) return;
          pick(pageId);
          router.push(stepHref("plan"));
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
  } else if (needsRouting && (!plan || !routing)) {
    body = <h1>Loading lead rules…</h1>;
  } else if (step === "plan" && plan) {
    body = (
      <RoutePlan
        page={page}
        plan={plan}
        people={people}
        update={updatePlan}
        all={all}
        setAll={(value) =>
          remember({
            ...draft,
            page: page.page_id,
            formScope: value ? "all" : "picked",
            completed: false,
          })
        }
      />
    );
    footer = (
      <Footer
        label={all ? "Next: review" : "Next: choose forms"}
        to={stepHref(all ? "review" : "forms")}
        disabled={plan.mode !== "forms" && !validRecipients}
      >
        <Info size={16} />
        {plan.mode !== "forms" && !validRecipients
          ? routingIssue
          : "Nothing is turned on until the last step."}
      </Footer>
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
        change={(ids) =>
          remember({ ...draft, page: page.page_id, forms: ids, plan })
        }
        planLabel={routes}
        people={people}
        byForm={plan?.by_form ?? {}}
        assign={
          plan?.mode === "forms"
            ? (ids, id) =>
                updatePlan({
                  ...plan,
                  by_form: {
                    ...plan.by_form,
                    ...Object.fromEntries(ids.map((form) => [form, id])),
                  },
                })
            : undefined
        }
      />
    );
    footer = (
      <Footer
        label="Next: review"
        to={stepHref("review")}
        disabled={!validPlan}
      >
        <b>{amount(picked.length, "form")} selected</b>
        <span role="status">
          {validPlan
            ? `Leads from the other ${amount(forms.length - picked.length, "form")} wait for you to assign. Nothing is lost.`
            : formIssue}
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
          routes={routes}
          mode={plan?.mode}
          shares={!!plan?.shares.length}
          all={all}
          testForm={draft?.testForm}
          setTestForm={(id) =>
            remember({ ...draft, page: page.page_id, testForm: id })
          }
          recipients={Object.fromEntries(
            Object.entries(assignments).map(([form, id]) => [
              form,
              people.find((person) => person.person_id === id)?.name ?? "",
            ]),
          )}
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
            : all
              ? "Turn on leads from this Page"
              : `Turn on leads from ${amount(picked.length, "form")}`
        }
        disabled={busy || !validPlan}
        onNext={() => void turnOn()}
      >
        <Info size={16} />
        {validPlan
          ? "Applies to new leads from the moment you connect."
          : formIssue}
      </Footer>
    );
  } else if (step === "manage" && page.active) {
    body = (
      <ManagePage
        key={page.page_id}
        page={page}
        forms={forms}
        people={people}
        change={() => {
          remember({ page: page.page_id });
          router.push(stepHref("plan"));
        }}
      />
    );
  } else if (step === "done" && page.active) {
    body = (
      <Done
        page={page}
        initialForm={draft?.testForm}
        eligible={forms.filter(
          (form) =>
            form.status === "ACTIVE" &&
            !page.paused_forms?.includes(form.id) &&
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
      back={step === "review" && all ? "plan" : back[step]}
      footer={footer}
      busy={busy}
    >
      {body}
      {children}
    </Frame>
  );
}
