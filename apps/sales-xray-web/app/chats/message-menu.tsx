"use client";

/**
 * What a person can do with one message, as on WhatsApp: hold it (or right
 * click) for the six reactions, Reply and Copy; swipe it right to reply
 * (owner, live bench, 18 Dec 2026).
 */

import { Copy, Reply } from "lucide-react";
import { useRef, type PointerEvent } from "react";

import { notify } from "../notice-center";
import { tick } from "../ui/haptics";
import { Sheet } from "../ui/sheet";
import type { ChatMessage } from "./chats-client";
import styles from "./message-menu.module.css";

export const REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🙏"] as const;
const HOLD_MS = 420;
const SLOP_PX = 10;
const SWIPE_PX = 56;

/** Hold and swipe on one bubble; swiping needs a chat that takes replies.
 *  Scrolling the chat always wins. */
export function useBubbleTouch(
  act: { onMenu: () => void; onReply?: () => void } | null,
) {
  const held = useRef<{
    node: HTMLElement;
    x: number;
    y: number;
    timer: number;
    swiping: boolean;
    far: boolean;
  } | null>(null);
  if (!act) return {};
  const slide = (node: HTMLElement, by: number, settle: boolean) => {
    node.style.transition = settle ? "transform 180ms ease-out" : "none";
    node.style.transform = by ? `translateX(${by}px)` : "";
  };
  const end = (reply: boolean) => {
    const now = held.current;
    held.current = null;
    if (!now) return;
    window.clearTimeout(now.timer);
    if (!now.swiping) return;
    slide(now.node, 0, true);
    if (reply && now.far) act.onReply?.();
  };
  return {
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      if (event.pointerType === "mouse") return;
      held.current = {
        node: event.currentTarget,
        x: event.clientX,
        y: event.clientY,
        swiping: false,
        far: false,
        timer: window.setTimeout(() => {
          if (!held.current || held.current.swiping) return;
          held.current = null;
          tick();
          act.onMenu();
        }, HOLD_MS),
      };
    },
    onPointerMove: (event: PointerEvent<HTMLElement>) => {
      const now = held.current;
      if (!now) return;
      const [dx, dy] = [event.clientX - now.x, event.clientY - now.y];
      if (!now.swiping) {
        if (Math.hypot(dx, dy) < SLOP_PX) return;
        window.clearTimeout(now.timer);
        if (!act.onReply || dx < Math.abs(dy) * 1.5) {
          held.current = null;
          return;
        }
        now.swiping = true;
        event.currentTarget.setPointerCapture?.(event.pointerId);
      }
      const by = Math.max(0, Math.min(72, (dx - SLOP_PX) * 0.7));
      const far = by >= SWIPE_PX;
      if (far && !now.far) tick();
      now.far = far;
      slide(now.node, by, false);
    },
    onPointerUp: () => end(true),
    onPointerCancel: () => end(false),
    onContextMenu: (event: { preventDefault: () => void }) => {
      event.preventDefault();
      if (held.current) window.clearTimeout(held.current.timer);
      held.current = null;
      act.onMenu();
    },
  };
}

export function MessageMenu({
  message,
  onClose,
  onReply,
  onReact,
}: {
  message: ChatMessage | null;
  onClose: () => void;
  /** Left out where the chat takes no replies to one message. */
  onReply?: (message: ChatMessage) => void;
  /** Left out where the chat takes no reactions. */
  onReact?: (message: ChatMessage, emoji: string) => void;
}) {
  const mine = message?.reactions?.find(
    (reaction) => reaction.direction === "out",
  )?.emoji;
  return (
    <Sheet
      wide="center"
      open={message !== null}
      onClose={onClose}
      title="Message"
      hideTitle
      closeButton={false}
    >
      {message ? (
        <div className={styles.menu}>
          {onReact ? (
            <div className={styles.faces} role="group" aria-label="React">
              {REACTIONS.map((emoji) => (
                <button
                  key={emoji}
                  data-sx-feature="chats_message_react"
                  type="button"
                  aria-label={`React ${emoji}`}
                  aria-pressed={mine === emoji}
                  onClick={() => {
                    onClose();
                    onReact(message, mine === emoji ? "" : emoji);
                  }}
                >
                  {emoji}
                </button>
              ))}
            </div>
          ) : null}
          {onReply ? (
            <button
              data-sx-feature="chats_message_reply"
              type="button"
              className={styles.row}
              onClick={() => {
                onClose();
                onReply(message);
              }}
            >
              <Reply size={22} strokeWidth={2} aria-hidden="true" />
              Reply
            </button>
          ) : null}
          {message.text ? (
            <button
              data-sx-feature="chats_message_copy"
              type="button"
              className={styles.row}
              onClick={() => {
                onClose();
                navigator.clipboard?.writeText(message.text ?? "").catch(() =>
                  notify({
                    id: "chats-copy",
                    tone: "error",
                    title: "Not copied",
                    message: "Your browser didn't allow it.",
                  }),
                );
              }}
            >
              <Copy size={22} strokeWidth={2} aria-hidden="true" />
              Copy
            </button>
          ) : null}
        </div>
      ) : null}
    </Sheet>
  );
}
