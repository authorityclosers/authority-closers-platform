"use client";

/**
 * One lead's WhatsApp conversation in the lead sheet: the thread, and a reply box
 * that follows WhatsApp's rules. Inside 24 hours of the person's last message the
 * seller writes freely; after that, an approved template, and only to someone who
 * agreed to WhatsApp (they wrote in, said yes on the form, or told the seller).
 */

import { MessageCircle } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { chatHref, fromWhatsApp, threadKey } from "../chats/chats-client";
import { OptInBox, TemplateBox } from "../chats/template-composer";
import { Badge, Button } from "../ui/kit";
import { AiHelp, useLeadAi } from "./ai-replies";
import { useDraft } from "./drafts";
import { ago, heldByLimits, LeadsError } from "./leads-client";
import { SendGuard, useOutreach } from "./outreach";
import styles from "./leads.module.css";
import {
  askedToStop,
  sendWhatsApp,
  waCall,
  windowLine,
  type WaConversation,
  type WaMessage,
} from "./whatsapp-client";

// The drawer keeps the latest few; the whole chat lives in Chats (owner, 20 Oct).
const RECENT = 3;

const STATUS: Record<string, string> = {
  queued: "Sending",
  sent: "Sent",
  delivered: "Delivered",
  read: "Read",
  failed: "Not sent",
};

function Bubble({ message }: { message: WaMessage }) {
  return (
    <li className={styles.waBubble} data-direction={message.direction}>
      <p>
        {message.text ??
          (message.template
            ? `Template: ${message.template}`
            : "A file or something WhatsApp can't show here")}
      </p>
      <small>
        {ago(message.at)}
        {message.direction === "out"
          ? ` · ${message.auto ? "Automatic" : (message.by ?? "Sales XRay")} · ${STATUS[message.status] ?? message.status}`
          : null}
        {message.error ? ` · ${message.error}` : null}
      </small>
    </li>
  );
}

export function WhatsAppThread({
  leadId,
  name = "this lead",
  manager = false,
  canSend,
  onChanged,
  shared,
}: {
  leadId: string;
  /** The lead's name, for the outreach "Send anyway" sheet (v1.95). */
  name?: string;
  /** An owner, admin or manager: may send past an outreach hold once. */
  manager?: boolean;
  canSend: boolean;
  onChanged?: () => void;
  /** The lead page's own read of this chat (shared with its timeline); without
      it, this reads the chat itself. `chat` undefined: still reading. */
  shared?: { chat: WaConversation | null | undefined };
}) {
  // What this section read or sent, for the lead it was for.
  const [own, setOwn] = useState<{
    leadId: string;
    chat: WaConversation | null;
  } | null>(null);
  const setChat = (next: WaConversation | null) =>
    setOwn({ leadId, chat: next });
  const reads = !shared;
  const chat =
    own?.leadId === leadId ? own.chat : shared ? (shared.chat ?? null) : null;
  // The same draft as in Chats: closing the lead never loses what was typed.
  const [text, setText] = useDraft(`chat:${threadKey("whatsapp", leadId)}`);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const lostSend = useRef<{ what: string; id: string } | null>(null);
  const ai = useLeadAi(leadId);
  // A template outside the 24 hours is outreach: its counter and guard first
  // (v1.95). A reply inside them is a conversation and never counted.
  const outsideWindow =
    !!chat?.configured &&
    !!chat.connected &&
    !chat.windowOpen &&
    !!chat.optedIn;
  const { guard, reload } = useOutreach(
    canSend && outsideWindow ? leadId : null,
    "whatsapp",
  );

  useEffect(() => {
    if (!reads) return;
    let live = true;
    waCall<WaConversation>(`/leads/${leadId}/whatsapp`)
      .then((data) => live && setChat(data))
      .catch(() => live && setChat(null));
    return () => {
      live = false;
    };
    // setChat only writes this lead's own state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leadId, reads]);

  if (!chat?.configured || !chat.connected) return null;
  const stopped = askedToStop(chat);
  const held = chat.held ?? null;

  // A send whose answer never came keeps its id: tapped again, it goes once.
  const sendOnce = async (body: Parameters<typeof sendWhatsApp>[1]) => {
    const what = JSON.stringify([leadId, body]);
    const id =
      lostSend.current?.what === what
        ? lostSend.current.id
        : crypto.randomUUID();
    lostSend.current = null;
    try {
      return await sendWhatsApp(leadId, { ...body, commandId: id });
    } catch (reason) {
      if (
        reason instanceof LeadsError &&
        reason.status >= 400 &&
        reason.status < 500
      )
        throw reason;
      lostSend.current = { what, id };
      throw new LeadsError(
        "We lost the connection, so it may have gone already. Send again: nobody gets it twice.",
        0,
      );
    }
  };
  const run = async (work: () => Promise<WaConversation>) => {
    setBusy(true);
    setNote(null);
    try {
      const next = await work();
      setChat(next);
      const last = next.messages[next.messages.length - 1];
      const refused = last?.direction === "out" && last.status === "failed";
      if (refused) setNote(last.error ?? "WhatsApp didn't take it.");
      onChanged?.();
      return !refused;
    } catch (reason) {
      setNote(
        reason instanceof LeadsError ? reason.message : "That didn't work.",
      );
      // Held by the outreach limits: the counter says why and when (v1.95).
      if (heldByLimits(reason)) {
        reload();
        onChanged?.();
      }
      return false;
    } finally {
      setBusy(false);
    }
  };

  const agreed = async (how: string) => {
    await run(() =>
      waCall<WaConversation>(`/leads/${leadId}/whatsapp/opt-in`, {
        method: "POST",
        body: JSON.stringify({
          commandId: crypto.randomUUID(),
          agreed: true,
          how,
        }),
      }),
    );
  };

  return (
    <section className={styles.waThread} aria-label="WhatsApp">
      <div className={styles.waHead}>
        <MessageCircle size={16} aria-hidden="true" />
        <h3 className={styles.stepLabel}>WhatsApp</h3>
        {stopped ? (
          <Badge tone="bad">Asked to stop</Badge>
        ) : chat.optedIn ? (
          <Badge tone="good">
            Agreed{chat.optInHow ? ` · ${chat.optInHow}` : ""}
          </Badge>
        ) : (
          <Badge>Not agreed yet</Badge>
        )}
        <Link
          data-sx-feature="lead_whatsapp_open_chats"
          className={styles.openChats}
          href={chatHref("whatsapp", leadId)}
          prefetch={false}
        >
          Open in Chats
        </Link>
      </div>
      {chat.messages.length > RECENT ? (
        <p className={styles.hint}>
          {chat.messages.length - RECENT} earlier message
          {chat.messages.length - RECENT === 1 ? "" : "s"} in Chats
        </p>
      ) : null}
      {chat.messages.length ? (
        <ol className={styles.waMessages}>
          {chat.messages.slice(-RECENT).map((message) => (
            <Bubble key={message.id} message={message} />
          ))}
        </ol>
      ) : (
        <p className={styles.hint}>No WhatsApp with this lead yet.</p>
      )}
      {canSend && held && !stopped ? (
        <p className={styles.hint}>{held.words}</p>
      ) : canSend && stopped ? (
        <OptInBox stopped onSave={agreed} />
      ) : canSend ? (
        <>
          {chat.optedIn ? (
            <p className={styles.hint}>{windowLine(chat)}</p>
          ) : null}
          <AiHelp
            ai={ai}
            leadId={leadId}
            channel="whatsapp"
            onDraft={(words) =>
              setText(text.trim() ? `${text.trimEnd()}\n${words}` : words)
            }
          />
          {chat.windowOpen ? (
            <div className={styles.waCompose}>
              <textarea
                aria-label="WhatsApp message"
                value={text}
                maxLength={4096}
                rows={2}
                placeholder="Write a reply"
                onChange={(event) => setText(event.target.value)}
              />
              <Button
                variant="primary"
                disabled={busy || !text.trim()}
                onClick={() =>
                  run(async () => {
                    const next = await sendOnce({ text: text.trim() });
                    setText("");
                    return next;
                  })
                }
              >
                Send
              </Button>
            </div>
          ) : chat.optedIn ? (
            <SendGuard
              leadId={leadId}
              name={name}
              guard={guard}
              manager={manager}
              onPassed={reload}
            >
              <TemplateBox
                detail={fromWhatsApp(chat)}
                to={{ channel: "whatsapp", leadId, accountId: null }}
                leadName={name === "this lead" ? null : name}
                manages={manager}
                busy={busy}
                onSend={({ name: template, ...rest }) =>
                  run(() => sendOnce({ template, ...rest }))
                }
              />
            </SendGuard>
          ) : (
            <OptInBox stopped={false} onSave={agreed} />
          )}
        </>
      ) : null}
      {note ? (
        <p className={styles.error} role="alert">
          {note}
        </p>
      ) : null}
    </section>
  );
}
