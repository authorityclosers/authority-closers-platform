"use client";

/**
 * Settings, WhatsApp, Message templates: what needs a hand first, then what
 * WhatsApp is still checking, then what is ready. One row a message, its
 * languages inside it; it opens in place to the message as people read it and
 * what can be done with it.
 *
 * WhatsApp's answer comes by itself: the server hears it from Meta, and while
 * something waits this page looks again quietly.
 */
import {
  CircleAlert,
  Hourglass,
  Languages,
  MessageCircleMore,
  PenLine,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { notify } from "../../notice-center";
import {
  PhoneAction,
  PhoneFold,
  PhoneLink,
  PhoneRows,
} from "../../settings/phone-rows";
import { LeadsError } from "../leads-client";
import type { WaNumber, WaStatus, WaTemplate } from "../whatsapp-client";
import { MessageBubble } from "./bubble";
import { checkTemplates, deleteTemplate } from "./client";
import { ReadyMade } from "./ready-made";
import {
  blanksOf,
  fill,
  forNumber,
  keyOf,
  KIND_WORDS,
  languageName,
  readable,
  standing,
  STANDING_WORDS,
  type Standing,
} from "./rules";
import { starterOf } from "./starters";
import { WriterSheet, type Start } from "./writer";
import styles from "./wa-templates.module.css";

/** How often the page looks while WhatsApp is checking something. */
export const LOOK_MS = 25_000;

const GROUPS: { key: Standing; label: string; icon: typeof Hourglass }[] = [
  { key: "fix", label: "Needs a fix", icon: CircleAlert },
  { key: "waiting", label: "WhatsApp is checking", icon: Hourglass },
  { key: "ready", label: "Ready to use", icon: MessageCircleMore },
];
const TONES = { fix: "problem", waiting: "calls", ready: "leads" } as const;

/** A message with its examples in place, as somebody reads it. */
export const example = (item: WaTemplate): string =>
  fill(
    item.text,
    blanksOf(item).map(
      (part) =>
        part.example ||
        (part.means === "name"
          ? "Asha"
          : part.means === "business"
            ? "our team"
            : part.label.toLowerCase()),
    ),
  );

function failed(title: string, reason: unknown) {
  notify({
    id: "whatsapp-settings",
    tone: "error",
    title,
    message:
      reason instanceof LeadsError
        ? reason.message
        : "Check your connection and try again.",
  });
}

/** One row a message; its languages, the worst off first, are inside. */
function grouped(templates: WaTemplate[]) {
  const order: Standing[] = ["fix", "waiting", "ready"];
  const byName = new Map<string, WaTemplate[]>();
  for (const item of templates)
    byName.set(item.name, [...(byName.get(item.name) ?? []), item]);
  return [...byName.values()].map((items) => ({
    items: items.sort(
      (a, b) => order.indexOf(standing(a)) - order.indexOf(standing(b)),
    ),
    where: standing(items[0]),
  }));
}

/** Opens the writer and says what happened once it is sent. */
function useWriter(
  number: WaNumber,
  status: WaStatus,
  onSaved: (next: WaStatus) => void,
) {
  const [start, setStart] = useState<Start | null>(null);
  const sheet = (
    <WriterSheet
      start={start}
      number={number}
      ours={status.business}
      onClose={() => setStart(null)}
      onSent={(next) => {
        setStart(null);
        onSaved(next);
        notify({
          id: "whatsapp-template",
          tone: "success",
          title: "WhatsApp is checking it",
          message:
            "Usually minutes, at most a day. We tell you when it’s ready.",
          timeout: 5000,
        });
      }}
    />
  );
  return { setStart, sheet };
}

/** The ready-made messages, and one's own: each opens written out. */
export function NewMessage({
  number,
  status,
  onSaved,
}: {
  number: WaNumber;
  status: WaStatus;
  onSaved: (next: WaStatus) => void;
}) {
  const { setStart, sheet } = useWriter(number, status, onSaved);
  const have: Record<string, string> = {};
  for (const item of forNumber(status.templates, number.id))
    have[item.name] ??= STANDING_WORDS[item.status] ?? "Yours already";
  return (
    <>
      <ReadyMade
        number={number}
        have={have}
        onOwn={() => setStart({ new: "own" })}
        onPick={(starter) => setStart({ new: "ready", starter })}
      />
      {sheet}
    </>
  );
}

export function MessageList({
  number,
  status,
  onSaved,
  onLook,
  newHref,
  test,
}: {
  number: WaNumber;
  status: WaStatus;
  onSaved: (next: WaStatus) => void;
  /** Reads the list again, without a word when that fails. */
  onLook: () => void;
  /** The screen with the ready-made ones. */
  newHref: string;
  /** The row that sends one to the person's own phone. */
  test?: (template: WaTemplate) => ReactNode;
}) {
  const { setStart, sheet } = useWriter(number, status, onSaved);
  const [busy, setBusy] = useState(false);
  const templates = forNumber(status.templates, number.id);
  const waiting = templates.some((item) => standing(item) === "waiting");

  const latest = useRef({ onLook, onSaved });
  useEffect(() => {
    latest.current = { onLook, onSaved };
  });
  useEffect(() => {
    if (!waiting) return;
    let live = true;
    // Meta itself once, for an answer that got lost; then what we heard.
    checkTemplates(number.id).then(
      (next) => live && latest.current.onSaved(next),
      () => undefined,
    );
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") latest.current.onLook();
    }, LOOK_MS);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [waiting, number.id]);

  const check = async () => {
    setBusy(true);
    try {
      onSaved(await checkTemplates(number.id));
      notify({
        id: "whatsapp-settings",
        tone: "success",
        title: "Up to date with WhatsApp",
        timeout: 3000,
      });
    } catch (reason) {
      failed("Couldn’t ask WhatsApp", reason);
    } finally {
      setBusy(false);
    }
  };
  const messages = grouped(templates);
  if (!messages.length)
    return (
      <>
        <NewMessage number={number} status={status} onSaved={onSaved} />
        <Bring busy={busy} onTap={() => void check()} />
      </>
    );
  return (
    <>
      <PhoneRows name="New">
        <PhoneLink
          icon={Plus}
          tone="leads"
          title="New message"
          href={newHref}
          feature="whatsapp_message_new"
        />
      </PhoneRows>
      {GROUPS.map(({ key, label, icon }) => {
        const here = messages.filter((message) => message.where === key);
        return here.length ? (
          <PhoneRows key={key} label={label}>
            {here.map(({ items }) => (
              <Message
                key={items[0].name}
                items={items}
                icon={icon}
                tone={TONES[key]}
                number={number}
                test={test}
                onStart={setStart}
                onSaved={onSaved}
              />
            ))}
          </PhoneRows>
        ) : null;
      })}
      <Bring busy={busy} onTap={() => void check()} />
      {sheet}
    </>
  );
}

function Bring({ busy, onTap }: { busy: boolean; onTap: () => void }) {
  return (
    <PhoneRows name="WhatsApp Manager">
      <PhoneAction
        icon={RefreshCw}
        title={busy ? "Asking WhatsApp…" : "Check with WhatsApp"}
        sub="Also brings messages made in WhatsApp Manager"
        busy={busy}
        feature="settings_whatsapp_sync"
        onTap={onTap}
      />
    </PhoneRows>
  );
}

function Message({
  items,
  icon,
  tone,
  number,
  test,
  onStart,
  onSaved,
}: {
  items: WaTemplate[];
  icon: typeof Hourglass;
  tone: (typeof TONES)[Standing];
  number: WaNumber;
  test?: (template: WaTemplate) => ReactNode;
  onStart: (start: Start) => void;
  onSaved: (next: WaStatus) => void;
}) {
  const [language, setLanguage] = useState(items[0].language);
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const item = items.find((each) => each.language === language) ?? items[0];
  const where = standing(item);
  const first = number.autoReplies.firstReply;
  const greets =
    first.on &&
    items.some((each) => keyOf(each) === `${first.template}|${first.language}`);
  const why =
    item.why ?? (where === "fix" ? "WhatsApp won’t send this one." : null);

  const remove = async () => {
    setBusy(true);
    try {
      onSaved(await deleteTemplate(number.id, item.name, item.language));
    } catch (reason) {
      failed("Not deleted", reason);
      setBusy(false);
      setSure(false);
    }
  };
  return (
    <PhoneFold
      icon={icon}
      tone={tone}
      title={readable(item.name)}
      sub={
        where === "fix"
          ? why
          : [
              greets
                ? "Greets new leads"
                : item.category === "MARKETING"
                  ? KIND_WORDS.MARKETING
                  : KIND_WORDS.UTILITY,
              items.length > 1
                ? items.map((each) => languageName(each.language)).join(", ")
                : item.language.startsWith("en")
                  ? null
                  : languageName(item.language),
            ]
              .filter(Boolean)
              .join(", ")
      }
      feature="whatsapp_message_open"
    >
      <div className={styles.open}>
        {items.length > 1 ? (
          <div
            className={styles.languages}
            role="tablist"
            aria-label="Language"
          >
            {items.map((each) => (
              <button
                key={each.language}
                type="button"
                role="tab"
                aria-selected={each === item}
                data-sx-feature="whatsapp_message_language_tab"
                onClick={() => {
                  setLanguage(each.language);
                  setSure(false);
                }}
              >
                {languageName(each.language)}
                {standing(each) === "ready" ? null : (
                  <small>
                    {STANDING_WORDS[each.status] ?? each.status.toLowerCase()}
                  </small>
                )}
              </button>
            ))}
          </div>
        ) : null}
        <MessageBubble
          text={example(item)}
          title={item.title}
          footer={item.footer}
          buttons={item.buttons}
          file={item.file}
        />
        {item.turned ? (
          <p className={styles.note}>
            WhatsApp counts this as an offer, so it costs more to send.
          </p>
        ) : null}
        {item.cannot ? <p className={styles.note}>{item.cannot}</p> : null}
        <ul className={styles.actions}>
          {item.editable && where === "fix" ? (
            <PhoneAction
              icon={PenLine}
              tone="leads"
              title="Fix it"
              opens
              feature="whatsapp_message_fix"
              onTap={() => onStart({ change: item })}
            />
          ) : null}
          {where === "ready" && !item.file && !item.cannot
            ? test?.(item)
            : null}
          {item.editable && where === "ready" ? (
            <PhoneAction
              icon={PenLine}
              title="Change the words"
              opens
              feature="whatsapp_message_change"
              onTap={() => onStart({ change: item })}
            />
          ) : null}
          {where !== "fix" && !item.file && !item.title ? (
            <PhoneAction
              icon={Languages}
              title="Add a language"
              opens
              feature="whatsapp_message_add_language"
              onTap={() =>
                onStart({
                  new: "language",
                  template: item,
                  taken: items.map((each) => each.language),
                  starter: starterOf(item.name),
                })
              }
            />
          ) : null}
          {sure ? (
            <li className={styles.sure}>
              <p>
                {`Delete ${items.length > 1 ? `the ${languageName(item.language)} one` : "it"} at WhatsApp too? Chats keep what was sent.`}
              </p>
              <div>
                <button
                  type="button"
                  className={styles.secondary}
                  data-sx-feature="whatsapp_message_keep"
                  onClick={() => setSure(false)}
                >
                  Keep it
                </button>
                <button
                  type="button"
                  className={styles.danger}
                  disabled={busy}
                  data-sx-feature="whatsapp_message_delete_yes"
                  onClick={() => void remove()}
                >
                  {busy ? "Deleting…" : "Delete"}
                </button>
              </div>
            </li>
          ) : (
            <PhoneAction
              icon={Trash2}
              title="Delete"
              danger
              feature="whatsapp_message_delete"
              onTap={() => setSure(true)}
            />
          )}
        </ul>
      </div>
    </PhoneFold>
  );
}
