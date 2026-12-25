"use client";

/**
 * The slim line itself: who, what they said, what stands behind it, and the one
 * thing to do. "Send" shows only with an answer short enough to be read here
 * whole; a longer one opens the chat, where it stands in the box. Every tap is
 * checked again on the server: too late, and the chat opens instead.
 */

import { X } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useRef, useState } from "react";

import { answerChat, type ChatAlert } from "../leads/ai-replies-client";
import { LeadsError } from "../leads/leads-client";
import { notify } from "../notice-center";
import { SlideText } from "../report-library/call-parts";
import { ChatAvatar } from "./channel-mark";
import { oneGreen } from "../ui/one/one";
import styles from "./chat-line.module.css";
import { CHATS_PATH, chatHref } from "./chats-client";
import { refreshChats } from "./chats-store";
import { closeAlert } from "./here";

/** An answer this long can be read in the line. */
export const READS_IN_LINE = 90;

export function ChatLine({
  alert,
  more = 0,
}: {
  alert: ChatAlert;
  /** How many other chats wait too. */
  more?: number;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const { leadId, channel, answer } = alert;
  const whole = answer && answer.length <= READS_IN_LINE ? answer : null;

  const open = () => {
    closeAlert(alert.mark);
    const href = chatHref(channel, leadId);
    // On the Chats page only the chat changes, and that is after the "#".
    if (pathname === CHATS_PATH) window.location.hash = href.split("#")[1];
    else router.push(href);
  };
  const act = async (what: "send_ready" | "let_ai") => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    try {
      await answerChat(
        leadId,
        channel,
        what,
        alert.messageId,
        what === "send_ready" && whole ? whole : undefined,
      );
      closeAlert(alert.mark);
      void refreshChats({ force: true });
    } catch (reason) {
      const said = reason instanceof LeadsError && reason.status > 0;
      notify({
        id: "chats-line",
        tone: said ? "info" : "error",
        title: said ? reason.message : "That didn't work",
        message: said ? undefined : "Check your internet and try again.",
      });
      // The chat shows what is true now.
      if (said) open();
    } finally {
      working.current = false;
      setBusy(false);
    }
  };
  const button = whole
    ? { what: "send_ready" as const, label: "Send" }
    : alert.canAi
      ? { what: "let_ai" as const, label: "Let AI answer" }
      : null;
  return (
    <div
      {...oneGreen(styles.line)}
      data-long={button?.what === "let_ai" ? "" : undefined}
      role="status"
    >
      <button
        data-sx-feature="chats_line_open"
        type="button"
        className={styles.open}
        aria-label={`Open the chat with ${alert.name}: ${alert.said}`}
        onClick={open}
      />
      <ChatAvatar name={alert.name} channel={channel} size={36} />
      <span className={styles.text}>
        <span className={styles.top}>
          <strong>
            <SlideText>{alert.name}</SlideText>
          </strong>
          {more ? <span>{more} more</span> : null}
        </span>
        <span className={styles.said}>{alert.said}</span>
        {!whole && alert.note ? (
          <span className={styles.note}>{alert.note}</span>
        ) : null}
      </span>
      {whole ? <span className={styles.answer}>{whole}</span> : null}
      {button ? (
        <button
          data-sx-feature="chats_line_act"
          data-sx-value={
            button.what === "send_ready" ? "ai_suggestion" : "ai_replies"
          }
          type="button"
          className={styles.act}
          aria-busy={busy || undefined}
          onClick={() => void act(button.what)}
        >
          {button.label}
        </button>
      ) : null}
      <button
        data-sx-feature="chats_line_close"
        type="button"
        className={styles.close}
        aria-label="Close"
        onClick={() => closeAlert(alert.mark)}
      >
        <X size={18} strokeWidth={2} aria-hidden="true" />
      </button>
    </div>
  );
}
