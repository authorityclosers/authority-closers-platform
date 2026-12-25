"use client";

/**
 * One approved message to the leads ticked in the list. Pick it, fill in what
 * is the same for everybody (each person's name and the business go in by
 * themselves), see who gets it and who doesn't, send.
 *
 * WhatsApp's rules stay the server's: only people with a recorded yes, never
 * one who said stop, and the send names the count the check showed. A send
 * keeps one id until it is through, also when this sheet or the app was closed
 * in between, so trying again never reaches anybody twice.
 */
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { notify } from "../../notice-center";
import { keepDraft, readDraft } from "../drafts";
import {
  bulkWhatsApp,
  commandId,
  LeadsError,
  readApprovedTemplates,
  type BulkWhatsApp,
} from "../leads-client";
import type { WaTemplate } from "../whatsapp-client";
import { costWords } from "../whatsapp-money";
import { MessageBubble } from "./bubble";
import type { WaMedia } from "./client";
import {
  FileChoice,
  MessageChoice,
  MessageParts,
  soFar,
  startValues,
} from "./message-picker";
import { readable } from "./rules";
import styles from "./wa-templates.module.css";

const people = (count: number) =>
  `${count} ${count === 1 ? "person" : "people"}`;

/** The send whose answer never came, kept with what was typed on this phone. */
const UNFINISHED = "wa-send-to-many";
/** Later than this, the same words to the same people are meant as new. */
const UNFINISHED_MS = 12 * 60 * 60_000;

function unfinished(ask: string): string | null {
  try {
    const kept = JSON.parse(readDraft(UNFINISHED)) as {
      ask?: unknown;
      id?: unknown;
      at?: unknown;
    };
    return kept.ask === ask &&
      typeof kept.id === "string" &&
      typeof kept.at === "number" &&
      Date.now() - kept.at < UNFINISHED_MS
      ? kept.id
      : null;
  } catch {
    return null;
  }
}

export function SendToMany({
  leadIds,
  onDone,
}: {
  leadIds: string[];
  onDone: () => void;
}) {
  const [have, setHave] = useState<{
    templates: WaTemplate[];
    business?: string | null;
  } | null>(null);
  const [lost, setLost] = useState(false);
  const [tries, setTries] = useState(0);
  const [template, setTemplate] = useState<WaTemplate | null>(null);
  const [values, setValues] = useState<string[]>([]);
  const [file, setFile] = useState<WaMedia | null>(null);
  const [plan, setPlan] = useState<BulkWhatsApp | null>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  // One id for this message to these people, until something in it changes.
  const command = useRef<string | null>(null);
  const changed = () => {
    command.current = null;
    setPlan(null);
    setSaid(null);
  };

  useEffect(() => {
    const controller = new AbortController();
    readApprovedTemplates(controller.signal).then(setHave, () => {
      if (!controller.signal.aborted) setLost(true);
    });
    return () => controller.abort();
  }, [tries]);

  if (lost)
    return (
      <div className={styles.writer} data-one="">
        <p className={styles.problem} role="alert">
          Couldn’t load your messages. Check your connection.
        </p>
        <button
          type="button"
          className={styles.secondary}
          data-sx-feature="whatsapp_many_load_again"
          onClick={() => {
            setLost(false);
            setTries((count) => count + 1);
          }}
        >
          Try again
        </button>
      </div>
    );
  if (!have) return <p className={styles.note}>Loading your messages…</p>;
  if (!have.templates.length)
    return (
      <p className={styles.note}>
        No approved messages yet.{" "}
        <Link
          href="/settings/apps/whatsapp/templates"
          data-sx-feature="whatsapp_many_no_messages"
        >
          Pick a ready-made one
        </Link>{" "}
        and WhatsApp approves it, usually in minutes.
      </p>
    );
  if (!template)
    return (
      <MessageChoice
        templates={have.templates}
        onPick={(item) => {
          setTemplate(item);
          setValues(
            startValues(item, { name: "{name}", business: "{business}" }),
          );
          setFile(null);
          changed();
        }}
      />
    );

  const ask = {
    leadIds,
    template: template.name,
    language: template.language,
    values,
    ...(file ? { mediaId: file.id } : {}),
  };
  const check = async () => {
    setBusy(true);
    setSaid(null);
    try {
      const begun = command.current ?? unfinished(JSON.stringify(ask));
      setPlan(await bulkWhatsApp(begun ? { ...ask, commandId: begun } : ask));
    } catch (reason) {
      setSaid(
        reason instanceof LeadsError
          ? reason.message
          : "Check your connection and try again.",
      );
    } finally {
      setBusy(false);
    }
  };
  const send = async () => {
    if (!plan) return;
    setBusy(true);
    setSaid(null);
    const what = JSON.stringify(ask);
    const id = (command.current ??= unfinished(what) ?? commandId());
    keepDraft(UNFINISHED, JSON.stringify({ ask: what, id, at: Date.now() }));
    try {
      const done = await bulkWhatsApp(ask, {
        commandId: id,
        confirm: plan.ready,
      });
      keepDraft(UNFINISHED, "");
      const missed = [
        done.failed
          ? `WhatsApp refused ${done.failed}. Their chats say why.`
          : null,
        done.held
          ? `${people(done.held)} held back by your rules${plan.cost && plan.cost.left !== null ? " or this month’s limit" : ""}.`
          : null,
        done.unsure
          ? `${people(done.unsure)} ${done.unsure === 1 ? "isn’t" : "aren’t"} confirmed yet. Look in their chats before you send again.`
          : null,
      ].filter(Boolean);
      notify({
        id: "bulk-leads",
        tone: missed.length ? "info" : "success",
        title: done.sent
          ? `Sent to ${people(done.sent)}`
          : done.unsure
            ? "Not confirmed yet"
            : "Nobody got it",
        message: missed.join(" ") || undefined,
        timeout: 6000,
      });
      onDone();
    } catch (reason) {
      // Only an answer from the server says for sure that nothing more went out.
      if (
        reason instanceof LeadsError &&
        reason.status >= 400 &&
        reason.status < 500
      ) {
        setSaid(reason.message);
        setPlan(null);
      } else
        setSaid(
          "We lost the connection, so some may have it already. Send again: nobody gets it twice.",
        );
      setBusy(false);
    }
  };
  const missing =
    values.some((value) => !value.trim()) || (!!template.file && !file);
  return (
    <div className={styles.writer} data-one="">
      <button
        type="button"
        className={styles.pick}
        disabled={busy}
        data-sx-feature="whatsapp_many_another"
        onClick={() => {
          setTemplate(null);
          changed();
        }}
      >
        <span>{readable(template.name)}</span>
        <small>Change</small>
      </button>
      <MessageParts
        template={template}
        values={values}
        only="other"
        onChange={(next) => {
          setValues(next);
          changed();
        }}
      />
      {template.file ? (
        <FileChoice
          kind={template.file}
          value={file?.id ?? null}
          onPick={(next) => {
            setFile(next);
            changed();
          }}
        />
      ) : null}
      <MessageBubble
        text={soFar(
          template,
          values.map((value) =>
            value === "{name}"
              ? "Asha"
              : value === "{business}"
                ? have.business || "our team"
                : value,
          ),
        )}
        title={template.title}
        footer={template.footer}
        buttons={template.buttons}
        file={template.file}
        fileName={file?.label}
      />
      {plan ? (
        <div className={styles.plan} role="status">
          <strong>
            {plan.ready
              ? `${people(plan.ready)} will get it, each with their own name.`
              : "Nobody here can get it yet."}
          </strong>
          {plan.skipped.map((item) => (
            <span key={item.reason}>
              {`${people(item.count)} won’t: ${item.words}.`}
            </span>
          ))}
          {plan.ready > plan.limit ? (
            <span>{`That’s more than ${plan.limit} at once. Tick fewer.`}</span>
          ) : null}
          {plan.ready && plan.cost ? <span>{costWords(plan.cost)}</span> : null}
        </div>
      ) : null}
      {said ? (
        <p className={styles.problem} role="alert">
          {said}
        </p>
      ) : null}
      {plan ? (
        <button
          type="button"
          className={styles.primary}
          disabled={
            busy ||
            !plan.ready ||
            plan.ready > plan.limit ||
            plan.cost?.fits === false
          }
          data-sx-feature="whatsapp_many_send"
          onClick={() => void send()}
        >
          {busy ? "Sending…" : `Send to ${people(plan.ready)}`}
        </button>
      ) : (
        <button
          type="button"
          className={styles.primary}
          disabled={busy || missing}
          data-sx-feature="whatsapp_many_check"
          onClick={() => void check()}
        >
          {busy ? "Checking…" : "See who gets it"}
        </button>
      )}
    </div>
  );
}
