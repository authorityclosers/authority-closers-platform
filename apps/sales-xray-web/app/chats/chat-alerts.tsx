"use client";

/**
 * A chat needs this person while they are elsewhere in the app: one slim line
 * under the page's top bar, and the message sound once. The server decides who
 * hears what and how often (chat_push.py), so this never rings by itself. The
 * line changes in place when they write again, and goes when it is answered,
 * opened, closed, or after its seconds; the number on Chats stays until then.
 */

import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

import { hashWords } from "../last-hash";
import { showTopLine } from "../notice-center";
import { playEvent } from "../sounds/player";
import { closeAlert, useChatAlerts, useHere } from "./here";
import { useMedia } from "./media";

const ChatLine = dynamic(() => import("./chat-line").then((m) => m.ChatLine), {
  ssr: false,
});

export const LINE_STAYS_MS = 20 * 1000;
const HEARD = "sx.chats.heard";

/** Once per notice on this device, also after a reload or in a second tab. */
function firstTime(mark: string): boolean {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(HEARD) ?? "[]");
    const list = Array.isArray(kept) ? kept.map(String) : [];
    if (list.includes(mark)) return false;
    localStorage.setItem(HEARD, JSON.stringify([...list, mark].slice(-40)));
  } catch {
    /* storage off: this page's own memory is enough */
  }
  return true;
}

/** The chats list itself is on screen: it shows them on top already. */
function useListInSight(): boolean {
  const pathname = usePathname();
  const wide = useMedia("(min-width: 900px)");
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const read = () => setOpen(hashWords(window.location.hash).has("chat"));
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, [pathname]);
  return pathname === "/chats" && (wide || !open);
}

export function ChatAlerts({ live }: { live: boolean }) {
  useHere(live);
  const alerts = useChatAlerts();
  const listed = useListInSight();
  const alert = alerts[0] ?? null;
  const marks = alerts.map((each) => each.mark).join("\n");

  useEffect(() => {
    const fresh = marks.split("\n").filter((mark) => mark && firstTime(mark));
    if (fresh.length) playEvent("sx.new_message");
  }, [marks]);

  const mark = listed ? null : (alert?.mark ?? null);
  useEffect(() => {
    if (!mark) return;
    const timer = window.setTimeout(() => closeAlert(mark), LINE_STAYS_MS);
    return () => window.clearTimeout(timer);
  }, [mark]);

  useEffect(() => {
    showTopLine(
      alert && !listed ? (
        <ChatLine key={alert.key} alert={alert} more={alerts.length - 1} />
      ) : null,
    );
  }, [alert, alerts.length, listed]);
  useEffect(() => () => showTopLine(null), []);
  return null;
}
