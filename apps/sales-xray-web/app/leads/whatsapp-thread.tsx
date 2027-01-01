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
import { aboutNow, useReplyBox } from "../chats/ai-words";
import { EarlierWords } from "../chats/earlier-words";
import { OtherDraft } from "../chats/other-draft";
import { saidNow } from "../chats/said";
import { OptInBox, TemplateBox } from "../chats/template-composer";
import { WayOn } from "../chats/way-on";
import { Badge, Button } from "../ui/kit";
import { AiHelp, useLeadAi } from "./ai-replies";
import { ago, heldByLimits, LeadsError } from "./leads-client";
import { SendGuard, useOutreach } from "./outreach";
import styles from "./leads.module.css";
import {
  askedToStop,
  ChatCrossed,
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
  // AI's words there belong to the message they answer (chats/ai-words.ts).
  const box = useReplyBox(
    `chat:${threadKey("whatsapp", leadId)}`,
    chat?.messages,
  );
  const { text } = box;
  const said = saidNow(chat?.messages ?? []);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const lostSend = useRef<{ what: string; id: string } | null>(null);
  const ai = useLeadAi(leadId, said);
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
  // What was on the screen meanwhile is no other message.
  const sendOnce = async (body: Parameters<typeof sendWhatsApp>[1]) => {
    const what = JSON.stringify([leadId, { ...body, seenId: undefined }]);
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
      // Why, and what to do about it, stand in the way on where there is one.
      if (refused && !next.way)
        setNote(last.error ?? "WhatsApp didn't take it.");
      onChanged?.();
      return !refused;
    } catch (reason) {
      setNote(
        reason instanceof LeadsError ? reason.message : "That didn't work.",
      );
      // They wrote again, or somebody answered: what is there now, first.
      if (
        reason instanceof ChatCrossed ||
        (reason instanceof LeadsError && reason.status === 409)
      )
        void waCall<WaConversation>(`/leads/${leadId}/whatsapp`)
          .then(setChat)
          .catch(() => undefined);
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
          ...(chat.noAt === undefined ? {} : { noAt: chat.noAt }),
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
        <OptInBox stopped final={!!chat.stopFinal} onSave={agreed} />
      ) : canSend ? (
        <>
          {chat.optedIn ? (
            <p className={styles.hint}>{windowLine(chat)}</p>
          ) : null}
          <AiHelp
            ai={ai}
            leadId={leadId}
            channel="whatsapp"
            said={said}
            onDraft={(words) => box.draft(words, aboutNow(chat.messages))}
          />
          {chat.windowOpen && box.other ? (
            <OtherDraft
              words={box.other}
              onUse={box.useOther}
              onDrop={box.dropOther}
            />
          ) : chat.windowOpen && box.earlier ? (
            <EarlierWords onClear={() => box.write("")} />
          ) : null}
          {chat.windowOpen ? (
            <div className={styles.waCompose}>
              <textarea
                aria-label="WhatsApp message"
                value={text}
                maxLength={4096}
                rows={2}
                placeholder="Write a reply"
                onChange={(event) => box.write(event.target.value)}
              />
              <Button
                variant="primary"
                disabled={busy || !text.trim()}
                onClick={async () => {
                  // The server looks whether they wrote or were answered since
                  // what is on the screen; AI's words as they came go only for that.
                  const sent = await run(() =>
                    sendOnce({
                      text: text.trim(),
                      seenId: chat.messages.at(-1)?.id,
                      ...(box.untouched ? { ready: true } : null),
                    }),
                  );
                  // One that didn't go is still in the box.
                  if (sent) box.sent(text);
                }}
              >
                Send
              </Button>
            </div>
          ) : chat.optedIn ? (
            <>
              {chat.way ? (
                <WayOn
                  way={chat.way}
                  name={name === "this lead" ? null : name}
                  manages={manager}
                />
              ) : null}
              {!chat.way ||
              (chat.way.key === "write_first" && chat.templates.length) ? (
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
              ) : null}
            </>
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
