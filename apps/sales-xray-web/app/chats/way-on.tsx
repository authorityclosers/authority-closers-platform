"use client";

/**
 * WhatsApp didn't take the last message, and sending it once more is no help:
 * what happened in one line, and the one thing that gets the chat going.
 * An offer WhatsApp held back for this person (its own limit, across all
 * businesses) opens the company's number to them instead: once they write, the
 * chat is free. Nothing here goes by itself, and the words say so.
 */

import { Check, Copy, Phone, QrCode, Share2 } from "lucide-react";
import Link from "next/link";
import { QRCodeSVG } from "qrcode.react";
import {
  useState,
  useSyncExternalStore,
  type ComponentPropsWithoutRef,
} from "react";

import type { WaWay } from "../leads/whatsapp-client";
import { Sheet } from "../ui/sheet";
import { nearDayAndTime } from "./chats-client";
import styles from "./way-on.module.css";

type LinkProps = Pick<
  ComponentPropsWithoutRef<typeof Link>,
  "href" | "onClick"
>;

const never = () => () => {};
const canShare = () =>
  typeof navigator.share === "function" &&
  window.matchMedia("(pointer: coarse)").matches;

const MANAGER = "https://business.facebook.com/wa/manage/home/";

/** What stands there, by why it didn't go. */
function wordsOf(
  way: WaWay,
  manages: boolean,
  now: Date,
): { title: string; line: string } {
  switch (way.key) {
    case "write_first": {
      const again = way.againAt ? new Date(way.againAt) : null;
      return {
        title: "WhatsApp held this one back",
        line:
          "If they write first, you can chat freely. " +
          (again && again > now
            ? `It won’t go again by itself: you can try from ${nearDayAndTime(way.againAt!, now)}.`
            : "It won’t go again by itself."),
      };
    }
    case "call":
      return {
        title: "This number isn’t on WhatsApp",
        line: "Call them, or ask for their WhatsApp number.",
      };
    case "payment":
      return {
        title: "WhatsApp needs a payment method",
        line: manages
          ? "Add one for your business, then send it again."
          : "Your owner can add one. Until then, call them.",
      };
    default:
      return {
        title: "Your WhatsApp number is in test mode",
        line: manages
          ? "It reaches only its saved test phones until its setup is finished."
          : "Your owner can finish its setup. Until then, call them.",
      };
  }
}

export function WayOn({
  way,
  name,
  manages = false,
  callLink,
  now,
}: {
  way: WaWay;
  /** Who it is about, for the sheet. */
  name?: string | null;
  manages?: boolean;
  callLink?: LinkProps;
  now?: Date;
}) {
  const [open, setOpen] = useState(false);
  const [opened] = useState(() => new Date());
  const { title, line } = wordsOf(way, manages, now ?? opened);
  const link = way.key === "write_first" ? way.link : null;
  const fix =
    !manages || way.key === "write_first" || way.key === "call"
      ? null
      : way.key === "payment"
        ? { href: MANAGER, label: "Add it", away: true }
        : {
            href: "/settings/apps/whatsapp",
            label: "Finish setup",
            away: false,
          };
  return (
    <div className={styles.wayOn} role="status">
      <p>
        <strong>{title}</strong>
        <span>{line}</span>
      </p>
      <div className={styles.wayActs}>
        {link ? (
          <button
            data-sx-feature="chats_write_first_open"
            type="button"
            className={styles.wayGo}
            onClick={() => setOpen(true)}
          >
            <QrCode size={18} aria-hidden="true" />
            Let them write first
          </button>
        ) : fix ? (
          <Link
            data-sx-feature="chats_way_fix"
            className={styles.wayGo}
            href={fix.href}
            {...(fix.away
              ? { target: "_blank", rel: "noopener noreferrer" }
              : {})}
          >
            {fix.label}
          </Link>
        ) : null}
        {callLink ? (
          <Link
            data-sx-feature="chats_way_call"
            className={styles.wayGo}
            data-quiet={link || fix ? "" : undefined}
            {...callLink}
          >
            <Phone size={18} aria-hidden="true" />
            Call
          </Link>
        ) : null}
      </div>
      {link ? (
        <WriteFirst
          open={open}
          onClose={() => setOpen(false)}
          link={link}
          text={way.text ?? ""}
          name={name}
        />
      ) : null}
    </div>
  );
}

/** The company's number as a code to scan and a link to share, their first
 *  message ready in it. They send it themselves. */
function WriteFirst({
  open,
  onClose,
  link,
  text,
  name,
}: {
  open: boolean;
  onClose: () => void;
  link: string;
  text: string;
  name?: string | null;
}) {
  const shares = useSyncExternalStore(never, canShare, () => false);
  const [copied, setCopied] = useState<boolean | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  const share = () =>
    void navigator.share({ url: link }).catch((reason: unknown) => {
      // Closing the phone's own share sheet is no fault; anything else copies.
      if (!(reason instanceof DOMException && reason.name === "AbortError"))
        void copy();
    });
  const done = copied ? (
    <Check size={18} aria-hidden="true" />
  ) : (
    <Copy size={18} aria-hidden="true" />
  );
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Let them write first"
      wide="center"
    >
      <div className={styles.first}>
        <p className={styles.firstLine}>
          {`${name || "They"} can scan this or open the link, then tap send. Your chat opens here.`}
        </p>
        <div className={styles.firstCode}>
          <QRCodeSVG
            value={link}
            size={224}
            level="M"
            marginSize={0}
            title="Opens a WhatsApp chat with your business"
          />
        </div>
        {text ? <q className={styles.firstWords}>{text}</q> : null}
        <div className={styles.firstActs}>
          {shares ? (
            <button
              data-sx-feature="chats_write_first_share"
              type="button"
              className={styles.wayGo}
              onClick={share}
            >
              <Share2 size={18} aria-hidden="true" />
              Share link
            </button>
          ) : null}
          <button
            data-sx-feature="chats_write_first_copy"
            type="button"
            className={styles.wayGo}
            data-quiet={shares ? "" : undefined}
            onClick={() => void copy()}
          >
            {done}
            {copied ? "Copied" : "Copy link"}
          </button>
        </div>
        <p className={styles.firstNote} role="status">
          {copied === false ? "Not copied. Let them scan the code." : ""}
        </p>
      </div>
    </Sheet>
  );
}
