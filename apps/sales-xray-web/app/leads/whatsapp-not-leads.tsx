"use client";

/**
 * Settings → WhatsApp → Not leads (sx-wa-inbound-ignore). Numbers that never
 * become leads when they write to the workspace's WhatsApp number: partners,
 * the owner's other phones, test phones. Team members' own numbers (from
 * their profiles) are left out already. Their messages stay in Chats.
 * Owners and admins only; for anyone else the API says no and this hides.
 * It never changes an existing lead.
 */

import { useEffect, useRef, useState } from "react";

import { notify } from "../notice-center";
import { cardStyles, Group, SaveBar } from "./app-card";
import { LeadsError } from "./leads-client";
import { waCall, type WaNotLead, type WaNotLeads } from "./whatsapp-client";

const MOST = 200;
const PATH = "/whatsapp/not-leads";

/** The last ten digits: "+91 98765 43210" and "098765 43210" are one number. */
function same(a: string, b: string): boolean {
  return a.replace(/\D/g, "").slice(-10) === b.replace(/\D/g, "").slice(-10);
}

/** The list as it is edited, and saving it. */
export function useNotLeads() {
  const [list, setList] = useState<WaNotLeads | null>(null);
  const [hidden, setHidden] = useState(false);
  const [draft, setDraft] = useState<WaNotLead[]>([]);
  const [number, setNumber] = useState("");
  const [label, setLabel] = useState("");
  const [invalid, setInvalid] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const sending = useRef(false);

  useEffect(() => {
    let live = true;
    waCall<WaNotLeads>(PATH)
      .then((data) => {
        if (!live) return;
        if (!Array.isArray(data?.entries)) {
          setHidden(true);
          return;
        }
        setList(data);
        setDraft(data.entries);
      })
      .catch(() => live && setHidden(true));
    return () => {
      live = false;
    };
  }, []);

  const dirty =
    list !== null && JSON.stringify(draft) !== JSON.stringify(list.entries);

  const add = () => {
    const typed = number.trim();
    if (typed.replace(/\D/g, "").length < 8) {
      setInvalid("Type a full phone number, e.g. +91 98765 43210.");
      return;
    }
    if (draft.some((item) => same(item.number, typed))) {
      setInvalid("That number is on the list already.");
      return;
    }
    if (draft.length >= MOST) {
      setInvalid(`Up to ${MOST} numbers.`);
      return;
    }
    setInvalid("");
    setSaved(false);
    setDraft([...draft, { number: typed, label: label.trim() || null }]);
    setNumber("");
    setLabel("");
  };

  const save = async () => {
    if (sending.current || !list) return;
    sending.current = true;
    setBusy(true);
    try {
      const next = await waCall<WaNotLeads>(PATH, {
        method: "PUT",
        body: JSON.stringify({
          entries: draft,
          expectedRevision: list.revision,
          commandId: crypto.randomUUID(),
        }),
      });
      setList(next);
      setDraft(next.entries);
      setSaved(true);
    } catch (reason) {
      notify({
        id: "whatsapp-not-leads",
        tone: "error",
        title: "Not leads not saved",
        message:
          reason instanceof LeadsError
            ? reason.message
            : "That didn't work. Try again.",
      });
      if (reason instanceof LeadsError && reason.status === 409) {
        // Someone saved since: take their revision; the edits here stay to check.
        waCall<WaNotLeads>(PATH)
          .then((latest) => setList(latest))
          .catch(() => undefined);
      }
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  return {
    list,
    hidden,
    draft,
    number,
    setNumber,
    label,
    setLabel,
    invalid,
    busy,
    saved,
    dirty,
    add,
    remove: (item: WaNotLead) => {
      setSaved(false);
      setDraft(draft.filter((other) => other !== item));
    },
    save,
    discard: () => {
      setDraft(list?.entries ?? []);
      setInvalid("");
    },
  };
}

export function WhatsAppNotLeads() {
  const {
    list,
    hidden,
    draft,
    number,
    setNumber,
    label,
    setLabel,
    invalid,
    busy,
    saved,
    dirty,
    add,
    remove,
    save,
    discard,
  } = useNotLeads();

  if (hidden || !list || !list.canEdit) return null;

  return (
    <Group
      title="Not leads"
      hint={
        <>
          Messages from these numbers stay in Chats but never become leads, and
          get no automatic reply. Your team&apos;s own numbers are left out
          already
          {list.team ? ` (${list.team} from their profiles)` : ""}. Leads you
          already have aren&apos;t changed.
        </>
      }
    >
      {draft.length ? (
        <ul className={cardStyles.list} aria-label="Not leads">
          {draft.map((item) => (
            <li key={item.number}>
              <span>
                <strong>{item.label || item.number}</strong>
                {item.label ? <small>{item.number}</small> : null}
              </span>
              <button
                type="button"
                className={cardStyles.quiet}
                data-danger=""
                disabled={busy}
                onClick={() => remove(item)}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className={cardStyles.quietText}>
          No numbers yet. Add partners, test phones and your other numbers.
        </p>
      )}
      <div className={cardStyles.fields}>
        <label className={cardStyles.field}>
          <span className={cardStyles.fieldLabel}>
            <strong>Phone number</strong>
          </span>
          <input
            value={number}
            inputMode="tel"
            maxLength={32}
            placeholder="+91 98765 43210"
            aria-invalid={Boolean(invalid)}
            onChange={(event) => setNumber(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                add();
              }
            }}
          />
        </label>
        <label className={cardStyles.field}>
          <span className={cardStyles.fieldLabel}>
            <strong>Who it is</strong>
            <small>Optional, e.g. Partner or Test phone</small>
          </span>
          <input
            value={label}
            maxLength={60}
            onChange={(event) => setLabel(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                add();
              }
            }}
          />
        </label>
      </div>
      {invalid ? (
        <small role="alert" className={cardStyles.quietText}>
          {invalid}
        </small>
      ) : null}
      <div>
        <button
          type="button"
          className={cardStyles.secondary}
          disabled={busy || !number.trim()}
          onClick={add}
        >
          Add number
        </button>
      </div>
      <SaveBar
        dirty={dirty}
        busy={busy}
        saved={saved}
        label="Save Not leads"
        savedText="Not leads saved."
        onSave={() => void save()}
        onDiscard={discard}
      />
    </Group>
  );
}
