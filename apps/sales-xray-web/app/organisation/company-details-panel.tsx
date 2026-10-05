import { Building2 } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  detailFields,
  noOrganisationSelected,
  OrgApiError,
  readOrganisationSettings,
  saveOrganisationSettings,
  type OrganisationDetails,
  type OrgRole,
} from "./organisation-api";
import styles from "./organisation.module.css";

const fields = [
  ["name", "Company name", 80],
  ["legal_name", "Legal name", 200],
  ["gstin", "GSTIN", 32],
  ["address", "Address", 1000],
  ["industry", "Industry", 100],
  ["team_size", "Team size", 80],
  ["website", "Website", 500],
  ["city", "City", 100],
] as const;
type Props = {
  tenantId: string;
  role: OrgRole | null;
  onSaved: () => void;
  onAccessLost: () => void;
  onMissing: () => void;
};

/** Each tenant/role lifetime owns its draft, requests and retry key. */
export function CompanyDetailsPanel(props: Props) {
  return (
    <section className={styles.card} aria-label="Company details">
      <h2>
        <Building2 size={16} aria-hidden="true" /> Company details
      </h2>
      {props.role === "owner" || props.role === "admin" ? (
        <DetailsForm key={`${props.tenantId}:${props.role}`} {...props} />
      ) : (
        <p className={styles.cardNote}>
          Only owners and admins can view and edit company details.
        </p>
      )}
    </section>
  );
}

function DetailsForm({ tenantId, onSaved, onAccessLost, onMissing }: Props) {
  const [draft, setDraft] = useState<OrganisationDetails | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [problem, setProblem] = useState("");
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);
  const [denied, setDenied] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const busy = useRef(false);
  const requestKey = useRef<string | null>(null);
  const callbacks = useRef({ onAccessLost, onMissing });
  useEffect(() => {
    callbacks.current = { onAccessLost, onMissing };
  }, [onAccessLost, onMissing]);

  const fail = (error: unknown) => {
    setMessage("");
    if (noOrganisationSelected(error)) {
      setDraft(null);
      requestKey.current = null;
      callbacks.current.onMissing();
    } else if (
      error instanceof OrgApiError &&
      (error.status === 401 || error.status === 403)
    ) {
      setDraft(null);
      requestKey.current = null;
      setDenied(true);
      setProblem("Company details access has changed. Refreshing permissions.");
      callbacks.current.onAccessLost();
    } else {
      setProblem(
        error instanceof OrgApiError && error.status === 422
          ? "Check the company details and try again."
          : error instanceof OrgApiError && error.status === 409
            ? "The save conflicted. Retry the same details, or edit them before saving."
            : "Company details could not be loaded or saved. Try again.",
      );
    }
  };
  // Read and write completions are ignored even if transport ignores abort.
  useEffect(() => {
    const active = new AbortController();
    controller.current = active;
    readOrganisationSettings(tenantId, active.signal)
      .then((value) => {
        if (!active.signal.aborted) setDraft(value);
      })
      .catch((error: unknown) => {
        if (!active.signal.aborted) fail(error);
      });
    return () => {
      active.abort();
      requestKey.current = null;
    };
    // Callbacks live in a ref so header refreshes do not reset an edited draft.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenantId, attempt]);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const active = controller.current;
    if (!draft || denied || busy.current || !active || active.signal.aborted)
      return;
    if (draft.name.trim().length < 2 || draft.name.trim().length > 80) {
      setProblem("Enter a company name of 2–80 characters.");
      return;
    }
    busy.current = true;
    setPending(true);
    setProblem("");
    setMessage("");
    requestKey.current ??= crypto.randomUUID();
    try {
      const value = await saveOrganisationSettings(
        tenantId,
        draft,
        requestKey.current,
        active.signal,
      );
      if (active.signal.aborted) return;
      setDraft(
        Object.fromEntries(
          detailFields.map((field) => [field, value[field]]),
        ) as OrganisationDetails,
      );
      requestKey.current = null;
      setMessage("Saved.");
      onSaved();
    } catch (error) {
      if (!active.signal.aborted) fail(error);
    } finally {
      if (!active.signal.aborted) {
        busy.current = false;
        setPending(false);
      }
    }
  };

  return (
    <>
      {problem ? (
        <p className={styles.note} role="alert">
          {problem}
        </p>
      ) : null}
      {!draft ? (
        denied ? null : problem ? (
          <button
            type="button"
            className={styles.secondary}
            onClick={() => {
              setProblem("");
              setAttempt((value) => value + 1);
            }}
          >
            Try again
          </button>
        ) : (
          <p className={styles.cardNote} role="status">
            Loading company details…
          </p>
        )
      ) : (
        <form className={styles.form} onSubmit={(event) => void save(event)}>
          {fields.map(([field, label, maxLength]) => (
            <label key={field}>
              <span>{label}</span>
              <input
                type="text"
                value={draft[field]}
                maxLength={maxLength}
                required={field === "name"}
                disabled={pending}
                onChange={(event) => {
                  requestKey.current = null;
                  setMessage("");
                  setProblem("");
                  setDraft({ ...draft, [field]: event.target.value });
                }}
              />
            </label>
          ))}
          <div className={`${styles.saveRow} ${styles.note}`}>
            <button type="submit" className={styles.primary} disabled={pending}>
              {pending ? "Saving…" : problem ? "Retry save" : "Save details"}
            </button>
            <small className={styles.hint} role="status">
              {message}
            </small>
          </div>
        </form>
      )}
    </>
  );
}
