"use client";

import { LogOut, RefreshCw, RotateCcw, Trash2, Users } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useId, useState, type FormEvent } from "react";

import { leaveIPhone, useSalesXraySignOut } from "./account-navigation";
import { requestWorkspace } from "./call-ownership";
import {
  lastDay,
  takeBackCompany,
  type MyCompanies,
} from "./companies/my-companies";
import { notify } from "./notice-center";
import { PhoneFold } from "./settings/phone-rows";
import { forgetPerson } from "./shell/forget-device";
import { BrandTile } from "./ui/brand-tile";
import { useDesk } from "./ui/desk";
import { useWorkspaceAccess } from "./workspace-access";
import styles from "./account-view.module.css";
import own from "./account-delete.module.css";

/**
 * Settings → Security → Delete account (Google Play, 23 Oct 2026: apps with
 * sign-up must let people start deletion inside the app).
 *
 * It opens under its row (no sheet on top of Settings), says what happens, and
 * asks for one thing at a time: a new owner for an organisation that has other
 * members, a word on each deleted company only they can still take back, a
 * fresh sign-in, then DELETE typed. The server closes the account
 * and signs it out everywhere (/v1/me/account-deletion); the data goes through
 * the owner-approved deletion process within 2 days, as /data-deletion says.
 */

const PATH = "/v1/me/account-deletion";
export const ACCOUNT_CLOSED_PATH = "/account-closed";

type Organisation = { id: string; name: string; otherMembers: number };
/** Deleted, and only this person can still take it back, until that day. */
type Closed = Organisation & { until: string };
type Preview = {
  confirmWord: string;
  freshSignIn: boolean;
  freshMinutes: number;
  staff: boolean;
  transferFirst: Organisation[];
  closesWithAccount: Organisation[];
  closed: Closed[];
};
type Step =
  | { state: "loading" }
  | { state: "error" }
  | { state: "ready"; preview: Preview };

function organisations(value: unknown): Organisation[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const raw = item as Record<string, unknown>;
    if (typeof raw.id !== "string" || typeof raw.name !== "string") return [];
    return [
      {
        id: raw.id,
        name: raw.name,
        otherMembers:
          typeof raw.other_members === "number" ? raw.other_members : 0,
      },
    ];
  });
}

function closedOnes(value: unknown): Closed[] {
  const raw = Array.isArray(value) ? value : [];
  return organisations(value).flatMap((each) => {
    const until = raw.find((item) => item?.id === each.id)?.until;
    return typeof until === "string" ? [{ ...each, until }] : [];
  });
}

export function parsePreview(value: unknown): Preview | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const body = value as Record<string, unknown>;
  if (typeof body.confirm_word !== "string" || !body.confirm_word) return null;
  return {
    confirmWord: body.confirm_word,
    freshSignIn: body.fresh_sign_in === true,
    freshMinutes:
      typeof body.fresh_minutes === "number" && body.fresh_minutes > 0
        ? body.fresh_minutes
        : 10,
    staff: body.staff === true,
    transferFirst: organisations(body.transfer_first),
    closesWithAccount: organisations(body.closes_with_account),
    closed: closedOnes(body.closed),
  };
}

function people(count: number) {
  return count === 1 ? "1 other member" : `${count} other members`;
}

export function DeleteAccountRow({
  defaultOpen = false,
  rows = false,
  companies,
  onCompanies,
}: {
  /** Review fixtures only: start with the panel open. */
  defaultOpen?: boolean;
  /** Inside Settings: a phone draws it as one of its rows; "always" where a
   *  computer has the same rows (Settings, Delete). */
  rows?: boolean | "always";
  /** Settings, Delete: their companies stand above and change there too. */
  companies?: MyCompanies;
  onCompanies?: (mine: MyCompanies) => void;
} = {}) {
  const [open, setOpen] = useState(defaultOpen);
  const regionId = useId();
  const phone = !useDesk() ? Boolean(rows) : rows === "always";
  if (phone)
    return (
      <PhoneFold
        icon={Trash2}
        tone="problem"
        title="Delete account"
        open={open}
        onToggle={setOpen}
      >
        {/* Asked again each time it opens, as on a computer. */}
        <div className={own.inRow}>
          {open ? (
            <DeleteAccountFlow
              id={regionId}
              onCancel={() => setOpen(false)}
              companies={companies}
              onCompanies={onCompanies}
            />
          ) : null}
        </div>
      </PhoneFold>
    );
  return (
    <>
      <div className={styles.row}>
        <div className={styles.rowLead}>
          <BrandTile icon={Trash2} size={36} tone="ink" />
          <div className={styles.rowText}>
            <span className={styles.rowLabel}>Delete account</span>
            <span className={styles.rowHint}>
              Close your account and delete its data.
            </span>
          </div>
        </div>
        <div className={styles.rowControl}>
          <button
            data-sx-feature="account_delete_delete_account"
            type="button"
            className={styles.danger}
            aria-expanded={open}
            aria-controls={regionId}
            onClick={() => setOpen((value) => !value)}
          >
            <Trash2 size={15} aria-hidden="true" />
            Delete account
          </button>
        </div>
      </div>
      {open ? (
        <DeleteAccountFlow id={regionId} onCancel={() => setOpen(false)} />
      ) : null}
    </>
  );
}

/** Signing in again opens the page the panel is on. */
const thisPage = () => window.location.pathname;

function DeleteAccountFlow({
  id,
  onCancel,
  companies,
  onCompanies,
}: {
  id: string;
  onCancel: () => void;
  companies?: MyCompanies;
  onCompanies?: (mine: MyCompanies) => void;
}) {
  const here = useWorkspaceAccess()?.context?.tenantId ?? null;
  const [step, setStep] = useState<Step>({ state: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [typed, setTyped] = useState("");
  const [sending, setSending] = useState(false);
  // Deleted companies they said may stay deleted, whatever comes.
  const [givenUp, setGivenUp] = useState<readonly string[]>([]);
  const [taking, setTaking] = useState<string | null>(null);
  const { signOut, signingOut } = useSalesXraySignOut(thisPage);
  const inputId = useId();
  const hintId = useId();

  useEffect(() => {
    const controller = new AbortController();
    void fetch(PATH, {
      credentials: "same-origin",
      cache: "no-store",
      headers: { accept: "application/json" },
      signal: controller.signal,
    })
      .then(async (response) => {
        const preview = response.ok
          ? parsePreview(await response.json())
          : null;
        if (controller.signal.aborted) return;
        // Taken back since: it is asked about again should it go again.
        setGivenUp((ids) =>
          ids.filter((one) => preview?.closed.some((each) => each.id === one)),
        );
        setStep(preview ? { state: "ready", preview } : { state: "error" });
      })
      .catch(() => {
        if (!controller.signal.aborted) setStep({ state: "error" });
      });
    return () => controller.abort();
    // One deleted or taken back above: asked again, with this step still up.
  }, [attempt, companies]);

  const recheck = useCallback(() => {
    setStep({ state: "loading" });
    setAttempt((value) => value + 1);
  }, []);

  async function takeBack({ id: company, name }: Closed) {
    if (taking) return;
    setTaking(company);
    try {
      const mine = await takeBackCompany(company);
      notify({ id: "company-back", tone: "success", title: `${name} is back` });
      if (onCompanies) onCompanies(mine);
      else recheck();
    } catch (error) {
      notify({
        id: "company-back",
        tone: "error",
        title: `${name} isn’t back`,
        message:
          error instanceof Error && error.message
            ? error.message
            : "Try again in a moment.",
      });
    }
    setTaking(null);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (step.state !== "ready" || sending) return;
    const word = step.preview.confirmWord;
    if (typed.trim().toUpperCase() !== word) return;
    setSending(true);
    try {
      const response = await fetch(PATH, {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          confirm: word,
          ...(step.preview.closed.length
            ? { give_up: step.preview.closed.map((each) => each.id) }
            : {}),
        }),
      });
      if (response.ok) {
        // The server signed this account out everywhere; drop this document too.
        leaveIPhone();
        // Nothing of theirs stays on this device either.
        await forgetPerson();
        // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- the closed account must leave the signed-in document and route cache.
        window.location.assign(ACCOUNT_CLOSED_PATH);
        return;
      }
      const body = (await response.json().catch(() => null)) as {
        detail?: { code?: unknown; message?: unknown };
      } | null;
      const code = body?.detail?.code;
      if (
        code === "fresh_sign_in" ||
        code === "transfer_ownership_first" ||
        code === "closed_organisations" ||
        code === "staff"
      ) {
        // Something changed since the preview: show the step it now needs.
        recheck();
      } else {
        notify({
          id: "delete-account",
          tone: "error",
          title: "Your account wasn’t deleted",
          message:
            typeof body?.detail?.message === "string"
              ? body.detail.message
              : "Try again in a moment.",
        });
      }
    } catch {
      notify({
        id: "delete-account",
        tone: "error",
        title: "Your account wasn’t deleted",
        message: "Check your connection and try again.",
      });
    }
    setSending(false);
  }

  if (step.state === "loading") {
    return (
      <div
        id={id}
        className={styles.deleteAccount}
        role="region"
        aria-label="Delete account"
      >
        <p className={styles.muted} role="status">
          Checking your account…
        </p>
      </div>
    );
  }
  if (step.state === "error") {
    return (
      <div
        id={id}
        className={styles.deleteAccount}
        role="region"
        aria-label="Delete account"
      >
        <p className={styles.muted}>We couldn’t check your account just now.</p>
        <div className={styles.deleteAccountActions}>
          <button
            data-sx-feature="account_delete_try_again"
            type="button"
            className={styles.secondary}
            onClick={recheck}
          >
            <RefreshCw size={15} aria-hidden="true" /> Try again
          </button>
        </div>
      </div>
    );
  }

  const { preview } = step;
  // The first one they have said nothing about yet.
  const asks = preview.closed.find((each) => !givenUp.includes(each.id));
  const handOver = preview.transferFirst[0];
  const matches = typed.trim().toUpperCase() === preview.confirmWord;
  return (
    <div
      id={id}
      className={styles.deleteAccount}
      role="region"
      aria-label="Delete account"
    >
      <div className={own.summary}>
        <p className={own.lead}>
          Your account closes at once and you’re signed out on every device.
          Within 2 days we delete:
        </p>
        <ul className={own.list}>
          <li>Your name, email address and mobile number</li>
          <li>Your recordings, transcripts and reports</li>
          <li>Your leads, with their notes and call history</li>
          <li>The connection to any Facebook Page you linked</li>
        </ul>
        {preview.closesWithAccount.map((organisation) => (
          <p key={organisation.id} className={styles.muted}>
            <strong>{organisation.name}</strong> closes too, because you’re its
            only member.
          </p>
        ))}
        {preview.closed
          .filter((each) => givenUp.includes(each.id))
          .map((each) => (
            <p key={each.id} className={styles.muted}>
              Nobody can take <strong>{each.name}</strong> back after this.
            </p>
          ))}
        <p className={styles.muted}>
          We keep invoices that tax law requires, a record of this request, and
          backups, which this doesn’t delete.{" "}
          <a
            data-sx-feature="account_delete_how_deletion_works"
            href="/data-deletion"
            target="_blank"
            rel="noopener"
          >
            How deletion works
          </a>
        </p>
      </div>

      {preview.staff ? (
        <div className={own.step}>
          <p className={own.stepTitle}>The owner closes staff accounts</p>
          <p className={styles.muted}>
            This account has staff access. Write to admin@authorityclosers.com
            to have it closed.
          </p>
        </div>
      ) : preview.transferFirst.length ? (
        <div className={own.step}>
          <p className={own.stepTitle}>First, make someone an owner</p>
          <p className={styles.muted}>
            Your team keeps its workspace when someone else is an owner too.
          </p>
          <ul className={own.organisations}>
            {preview.transferFirst.map((organisation) => (
              <li key={organisation.id}>
                <span className={own.organisationName}>
                  {organisation.name}
                </span>
                <span className={styles.muted}>
                  {people(organisation.otherMembers)}
                </span>
              </li>
            ))}
          </ul>
          <div className={styles.deleteAccountActions}>
            {here && handOver.id !== here ? (
              // Its people stand in that company: it opens there.
              <button
                data-sx-feature="account_delete_choose_a_new_owner"
                type="button"
                className={styles.secondary}
                onClick={() => requestWorkspace(handOver.id, "/organisation")}
              >
                <Users size={15} aria-hidden="true" /> Make someone an owner
              </button>
            ) : (
              <Link
                data-sx-feature="account_delete_choose_a_new_owner"
                className={styles.secondary}
                href="/organisation"
              >
                <Users size={15} aria-hidden="true" /> Make someone an owner
              </Link>
            )}
            <button
              data-sx-feature="account_delete_check_again"
              type="button"
              className={styles.secondary}
              onClick={recheck}
            >
              <RefreshCw size={15} aria-hidden="true" /> Check again
            </button>
          </div>
        </div>
      ) : asks ? (
        <div className={own.step} key={asks.id}>
          <p className={own.stepTitle}>{asks.name} can still come back</p>
          <p className={styles.muted}>
            Only you can take it back, until {lastDay(asks.until)}.{" "}
            {asks.otherMembers
              ? "Take it back and make someone else an owner, or leave it deleted: then nobody can take it back."
              : "Leave it deleted and nobody can take it back."}
          </p>
          <div className={styles.deleteAccountActions}>
            <button
              data-sx-feature="account_delete_take_company_back"
              type="button"
              className={styles.secondary}
              disabled={taking !== null}
              onClick={() => void takeBack(asks)}
            >
              <RotateCcw size={15} aria-hidden="true" />
              {taking === asks.id ? "Taking it back" : "Take it back"}
            </button>
            <button
              data-sx-feature="account_delete_leave_company_deleted"
              type="button"
              className={styles.secondary}
              disabled={taking !== null}
              onClick={() => setGivenUp((ids) => [...ids, asks.id])}
            >
              Leave it deleted
            </button>
          </div>
        </div>
      ) : !preview.freshSignIn ? (
        <div className={own.step}>
          <p className={own.stepTitle}>Sign in again first</p>
          <p className={styles.muted}>
            For your safety, sign out and back in, then delete your account
            within {preview.freshMinutes} minutes.
          </p>
          <div className={styles.deleteAccountActions}>
            <button
              data-sx-feature="account_delete_sign_out"
              type="button"
              className={styles.secondary}
              disabled={signingOut}
              onClick={() => void signOut()}
            >
              <LogOut size={15} aria-hidden="true" />
              {signingOut ? "Signing out…" : "Sign out to sign in again"}
            </button>
            <button
              data-sx-feature="account_delete_not_now"
              type="button"
              className={styles.secondary}
              onClick={onCancel}
            >
              Not now
            </button>
          </div>
        </div>
      ) : (
        <form className={own.step} onSubmit={(event) => void submit(event)}>
          <label className={own.stepTitle} htmlFor={inputId}>
            Type {preview.confirmWord} to confirm
          </label>
          <input
            data-sx-feature="account_delete_typed"
            id={inputId}
            className={own.confirm}
            value={typed}
            autoComplete="off"
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            aria-describedby={hintId}
            onChange={(event) => setTyped(event.target.value)}
          />
          <p id={hintId} className={styles.muted}>
            Changed your mind later? Write to admin@authorityclosers.com before
            the 2 days are up.
          </p>
          <div className={styles.deleteAccountActions}>
            <button
              data-sx-feature="account_delete_delete_my_account"
              data-sx-kind="submit"
              type="submit"
              className={own.destroy}
              disabled={!matches || sending}
            >
              <Trash2 size={15} aria-hidden="true" />
              {sending ? "Deleting…" : "Delete my account"}
            </button>
            <button
              data-sx-feature="account_delete_cancel"
              type="button"
              className={styles.secondary}
              onClick={onCancel}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
