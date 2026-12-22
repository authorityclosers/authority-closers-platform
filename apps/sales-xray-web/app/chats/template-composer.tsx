"use client";

/**
 * WhatsApp after 24 hours: only an approved template may go, and only to
 * someone who agreed to hear from the business. This box picks a template,
 * fills its parts, shows exactly what they will read, and sends it; before a
 * yes, it notes how they agreed instead.
 */

import { CheckCircle2, SendHorizontal } from "lucide-react";
import { useState } from "react";

import { LeadsError } from "../leads/leads-client";
import { filled, type WaTemplate } from "../leads/whatsapp-client";
import { notify } from "../notice-center";
import { Picker } from "../ui/picker";
import { recordOptIn, sendTemplate, type ChatDetail } from "./chats-client";
import styles from "./chats.module.css";

const keyOf = (template: WaTemplate) => `${template.name}|${template.language}`;

/** "first_visit_reminder" → "First visit reminder". */
export function templateName(name: string): string {
  const words = name.replace(/_/g, " ").trim();
  return words ? words[0].toUpperCase() + words.slice(1) : name;
}

/** What stands for a lead who gave no name: nobody is greeted with it. */
const NO_NAME =
  /^((new )?\S+ contact|(unnamed|unknown|new) lead|someone|a lead|no name)$/i;
/** "Dr" or "Shri" is no first name: such a lead is greeted by the whole name. */
const HONORIFIC =
  /^(mr|mrs|ms|miss|dr|prof|adv|er|shri|shree|sri|smt|श्री|श्रीमती|सौ|डॉ)\.?$/iu;

/** "Hi {{1}}, …" greets the lead: their first name is already in its place. */
function startValues(
  template: WaTemplate | undefined | null,
  name: string | null | undefined,
): string[] {
  const whole = (name ?? "").trim().replace(/\s+/g, " ");
  if (NO_NAME.test(whole)) return [];
  const words = whole.split(" ");
  const greeted = HONORIFIC.test(words[0]) ? words : words.slice(0, 1);
  return template &&
    greeted.every((word) => /^\p{L}[\p{L}\p{M}'’.-]*$/u.test(word)) &&
    !HONORIFIC.test(greeted.join(" ")) &&
    /^\s*(hi|hello|hey|dear|namaste|namaskar|नमस्ते|नमस्कार)[\s,!]*\{\{1\}\}/iu.test(
      template.text,
    )
    ? [greeted.join(" ")]
    : [];
}

function failed(reason: unknown, title: string) {
  notify({
    id: "chats-whatsapp",
    tone: "error",
    title,
    message:
      reason instanceof LeadsError
        ? reason.message
        : "That didn't work. Try again.",
  });
}

export function TemplateComposer({
  detail,
  leadId,
  leadName,
  onSent,
}: {
  detail: ChatDetail;
  leadId: string;
  leadName?: string | null;
  onSent: (next: ChatDetail) => void;
}) {
  const [pickedKey, setPickedKey] = useState(
    detail.templates[0] ? keyOf(detail.templates[0]) : "",
  );
  const [values, setValues] = useState<string[]>(() =>
    startValues(detail.templates[0], leadName),
  );
  const [busy, setBusy] = useState(false);
  const picked =
    detail.templates.find((template) => keyOf(template) === pickedKey) ?? null;

  if (!detail.templates.length)
    return (
      <p className={styles.composeNote}>
        No approved WhatsApp templates yet. A manager adds them in WhatsApp
        settings; Meta approves each one, usually within a day.
      </p>
    );

  const missing = picked
    ? Array.from({ length: picked.parts }, (_, index) => index).filter(
        (index) => !values[index]?.trim(),
      ).length
    : 1;
  const send = async () => {
    if (!picked) return;
    setBusy(true);
    try {
      const next = await sendTemplate(leadId, picked, values);
      setValues(startValues(picked, leadName));
      onSent(next);
    } catch (reason) {
      failed(reason, "Template not sent");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={styles.templateBox}>
      <label className={styles.templatePick}>
        <span>Template</span>
        <Picker
          data-sx-feature="chats_template_composer_template"
          title="Template"
          value={pickedKey || null}
          options={detail.templates.map((template) => ({
            key: keyOf(template),
            label: `${templateName(template.name)} (${template.language})`,
          }))}
          onChange={(key) => {
            setPickedKey(key ?? "");
            setValues(
              startValues(
                detail.templates.find((template) => keyOf(template) === key),
                leadName,
              ),
            );
          }}
        />
      </label>
      {picked && picked.parts ? (
        <div className={styles.templateParts}>
          {Array.from({ length: picked.parts }, (_, index) => (
            <input
              data-sx-feature="chats_template_composer_values"
              key={index}
              aria-label={`Fill in part ${index + 1}`}
              placeholder={`Part ${index + 1}`}
              maxLength={200}
              value={values[index] ?? ""}
              onChange={(event) =>
                setValues((current) => {
                  const next = [...current];
                  next[index] = event.target.value;
                  return next;
                })
              }
            />
          ))}
        </div>
      ) : null}
      {picked ? (
        <div className={styles.templatePreview}>
          <span>They will read</span>
          <p>{filled(picked.text, values)}</p>
        </div>
      ) : null}
      <button
        data-sx-feature="chats_template_composer_send"
        type="button"
        className={styles.templateSend}
        disabled={busy || !picked || missing > 0}
        onClick={() => void send()}
      >
        <SendHorizontal size={16} aria-hidden="true" />
        {busy
          ? "Sending…"
          : missing > 0 && picked
            ? `Fill in ${missing} part${missing === 1 ? "" : "s"}`
            : "Send template"}
      </button>
    </div>
  );
}

export function OptInBox({
  leadId,
  onSaved,
}: {
  leadId: string;
  onSaved: (next: ChatDetail) => void;
}) {
  const [how, setHow] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      onSaved(await recordOptIn(leadId, how));
    } catch (reason) {
      failed(reason, "Not saved");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={styles.optIn}>
      <input
        data-sx-feature="chats_template_composer_how_they_agreed"
        aria-label="How they agreed"
        placeholder="How they agreed, e.g. said yes on the call"
        maxLength={200}
        value={how}
        onChange={(event) => setHow(event.target.value)}
      />
      <button
        data-sx-feature="chats_template_composer_save"
        type="button"
        className={styles.templateSend}
        disabled={busy}
        onClick={() => void save()}
      >
        <CheckCircle2 size={16} aria-hidden="true" />
        {busy ? "Saving…" : "They agreed"}
      </button>
    </div>
  );
}
