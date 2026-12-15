"use client";

import { Check } from "lucide-react";
import { useId, useRef, useState, type FormEvent } from "react";

import {
  createOrganisation,
  OrgApiError,
} from "../organisation/organisation-api";
import { TRIAL_TERMS } from "../billing/trial-copy";
import { Button, Dialog, Field } from "../ui/kit";
import styles from "./create-organisation-dialog.module.css";
import { WorkspaceTile } from "./workspace-picker";

/**
 * "Create an organisation" from the workspace menu. The creator becomes its
 * owner; the shell then opens the new workspace on its Members tab.
 */
export function CreateOrganisationDialog({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (tenantId: string) => void;
}) {
  const formId = useId();
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // Set the moment a press sends, before React draws the busy button: a second
  // press in the same moment finds it and sends nothing (QA robot, 31 Oct 2026).
  const sending = useRef(false);
  // One key per name: sending the same name again can't create two.
  const request = useRef<{ name: string; key: string } | null>(null);

  const close = () => {
    if (busy || sending.current) return;
    setError("");
    onClose();
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || sending.current) return;
    const clean = name.trim().replace(/\s+/g, " ");
    if (clean.length < 2 || clean.length > 80) {
      setError("Use 2 to 80 characters.");
      return;
    }
    if (request.current?.name !== clean)
      request.current = { name: clean, key: crypto.randomUUID() };
    sending.current = true;
    setBusy(true);
    setError("");
    try {
      const created = await createOrganisation(clean, request.current.key);
      // Busy stays on: the page moves into the new workspace.
      onCreated(created.tenantId);
    } catch (failure) {
      sending.current = false;
      setBusy(false);
      setError(
        failure instanceof OrgApiError
          ? failure.message
          : "Check your connection and try again.",
      );
    }
  };

  return (
    <Dialog
      data-sx-feature="shell_create_organisation_create_an_organisation"
      open={open}
      title="Create an organisation"
      description="Bring your sales team together: their calls and reports in one place."
      onClose={close}
      actions={
        <>
          <Button
            data-sx-feature="shell_create_organisation_cancel"
            variant="ghost"
            onClick={close}
            disabled={busy}
          >
            Cancel
          </Button>
          <Button
            data-sx-feature="shell_create_create_organisation"
            data-sx-kind="submit"
            variant="primary"
            type="submit"
            form={formId}
            disabled={busy}
          >
            {busy ? "Creating…" : "Create organisation"}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={(event) => void submit(event)} noValidate>
        <Field
          label="Organisation name"
          error={error || undefined}
          hint={`You’ll be its owner. Your first eligible organisation gets ${TRIAL_TERMS}, whichever ends first, shared by its members. No card needed. One organisation trial per verified creator; prior organisation trial use counts. Existing seat rules apply.`}
        >
          <input
            data-sx-feature="shell_create_organisation_name"
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setError("");
            }}
            maxLength={80}
            autoComplete="organization"
            autoFocus
            aria-invalid={error ? true : undefined}
            disabled={busy}
          />
        </Field>
        {/* How it will look, and what happens next (owner, live bench,
            11 Dec 2026: "a serious form, like a real one"). */}
        <div className={styles.preview} aria-hidden="true">
          <WorkspaceTile
            workspace={{
              tenant_id: "new",
              kind: "organisation",
              name: name.trim() || "New organisation",
            }}
            size="lg"
          />
          <span>
            <b>{name.trim() || "Your organisation"}</b>
            <small>Organisation · Owner</small>
          </span>
        </div>
        <ul className={styles.next} aria-label="What happens next">
          <li>
            <Check size={16} strokeWidth={2.6} aria-hidden="true" />
            You become its owner.
          </li>
          <li>
            <Check size={16} strokeWidth={2.6} aria-hidden="true" />
            Invite your sellers from Members.
          </li>
          <li>
            <Check size={16} strokeWidth={2.6} aria-hidden="true" />
            Their calls and reports come together here.
          </li>
        </ul>
      </form>
    </Dialog>
  );
}
