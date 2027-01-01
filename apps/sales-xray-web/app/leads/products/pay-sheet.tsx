"use client";

/**
 * Ask a customer for money with the company's own Razorpay. One amount, what
 * it is for, one tap: the link goes to them in the chat. When it is paid the
 * lead turns Won by itself, with what came in.
 */

import { Copy, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { HeroCall, WhatsAppMark } from "../../dashboard/hero-call";
import { notify } from "../../notice-center";
import { Skeleton } from "../../ui/kit";
import { Sheet } from "../../ui/sheet";
import { whatsappHref } from "../leads-client";
import { rupees } from "../money/money-words";
import { LinkIcon } from "./link-icon";
import styles from "./lead-sale.module.css";
import { endLink, lookAtLink, makeLink } from "./pay-client";
import { linkAbout, linkWords } from "./pay-words";
import {
  newCommand,
  ProductsError,
  type LeadSales,
  type PayLink,
} from "./products-client";
import { whole } from "./products-words";

const MOST = 50_000_000;
const failed = (title: string, error: unknown) =>
  notify({
    id: "pay-failed",
    tone: "error",
    title,
    message: error instanceof ProductsError ? error.message : undefined,
  });
const messageOf = (link: PayLink) =>
  `${link.words ? `${link.words}: ` : "Pay "}${rupees(link.amount)}\n${link.url}`;

export function PaySheet({
  lead,
  who,
  phone,
  sales,
  ask,
  canEdit = true,
  open,
  onClose,
  onSales,
  onWords,
}: {
  lead: string;
  /** Null: hidden or none. */
  phone?: string | null;
  /** Where the lead itself isn't on the screen (Money to collect). */
  who?: string;
  /** Null while it is read. */
  sales: LeadSales | null;
  /** What they still owe and for what, where that is known (Money to collect). */
  ask?: { amount: number; words: string };
  /** Who only looks makes, sends and ends nothing. */
  canEdit?: boolean;
  open: boolean;
  onClose: () => void;
  onSales: (sales: LeadSales) => void;
  /** In a chat: the message goes into its box, to be read and sent there. */
  onWords?: (words: string) => void;
}) {
  const links = sales?.links ?? [];
  const wanted = (sales?.wants ?? [])
    .map((one) => (one.pieces > 1 ? `${one.name} × ${one.pieces}` : one.name))
    .join(", ")
    .slice(0, 200);
  const waiting = links.filter((one) => one.state === "open");
  // Until somebody taps or types, what is known of the lead stands there.
  const [chosen, setAsking] = useState<boolean | null>(null);
  const [typed, setText] = useState<string | null>(null);
  const [said, setWords] = useState<string | null>(null);
  const asking = chosen ?? !links.length;
  const usual = ask?.amount ?? sales?.total;
  const text = typed ?? (usual ? usual.toLocaleString("en-IN") : "");
  const words = said ?? (ask?.words || wanted);
  const [busy, setBusy] = useState(false);
  const command = useRef<{ said: string; id: string } | null>(null);
  const amount = whole(text, MOST);

  // Somebody may be paying right now: the open links are looked at when this
  // opens and while it is open, a few times and then no more.
  const open_ = waiting.map((one) => one.link_id).join();
  const latest = useRef(onSales);
  useEffect(() => {
    latest.current = onSales;
  });
  useEffect(() => {
    if (!open || !open_ || !canEdit) return;
    let left = 8;
    let stopped = false;
    const look = async () => {
      if (document.hidden) return;
      left -= 1;
      for (const id of open_.split(",").slice(0, 3)) {
        try {
          const next = await lookAtLink(lead, id);
          if (stopped) return;
          latest.current(next);
        } catch {
          return; // It is said when a person asks.
        }
      }
    };
    void look();
    const timer = setInterval(() => {
      if (left <= 0) clearInterval(timer);
      else void look();
    }, 15_000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [open, open_, lead, canEdit]);

  const make = async () => {
    if (amount === null || busy) return;
    const what = JSON.stringify([amount, words.trim()]);
    if (command.current?.said !== what)
      command.current = { said: what, id: newCommand() };
    setBusy(true);
    try {
      const made = await makeLink(lead, {
        command_id: command.current.id,
        amount,
        ...(words.trim() ? { words: words.trim() } : {}),
      });
      command.current = null;
      onSales(made.sales);
      if (onWords) {
        onWords(made.message);
        onClose();
      } else setAsking(false);
    } catch (error) {
      failed("No link yet", error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={who ?? (asking ? "Ask for a payment" : "Payments")}
      data-sx-feature="lead_pay_sheet"
    >
      <div className={styles.view} aria-busy={!sales}>
        {!sales ? (
          <>
            <Skeleton width="60%" height={64} />
            <Skeleton width="100%" height={84} />
            <Skeleton width="100%" height={60} radius={30} />
          </>
        ) : asking ? (
          <form
            className={styles.view}
            onSubmit={(event) => {
              event.preventDefault();
              void make();
            }}
          >
            <label className={styles.amount}>
              <span>₹</span>
              <input
                inputMode="numeric"
                autoComplete="off"
                aria-label="How much, in rupees"
                placeholder="0"
                value={text}
                onChange={(event) => setText(event.target.value)}
              />
            </label>
            <label className={styles.field}>
              <span>For what</span>
              <input
                autoComplete="off"
                maxLength={200}
                placeholder="100 books"
                value={words}
                onChange={(event) => setWords(event.target.value)}
              />
            </label>
            <HeroCall
              type="submit"
              phone={false}
              disabled={amount === null || busy}
              data-sx-feature="lead_pay_make"
            >
              {busy ? "Making the link" : "Make the link"}
            </HeroCall>
          </form>
        ) : (
          <>
            <ul className={styles.links}>
              {links.map((link) => (
                <OneLink
                  key={link.link_id}
                  lead={lead}
                  phone={phone}
                  link={link}
                  canEdit={canEdit}
                  onSales={onSales}
                  onWords={
                    onWords
                      ? (said) => {
                          onWords(said);
                          onClose();
                        }
                      : undefined
                  }
                />
              ))}
            </ul>
            {canEdit && sales.pay ? (
              <button
                type="button"
                className={styles.quiet}
                data-sx-feature="lead_pay_another"
                onClick={() => setAsking(true)}
              >
                Ask for another payment
              </button>
            ) : null}
          </>
        )}
      </div>
    </Sheet>
  );
}

function OneLink({
  lead,
  phone,
  link,
  canEdit,
  onSales,
  onWords,
}: {
  lead: string;
  phone?: string | null;
  link: PayLink;
  canEdit: boolean;
  onSales: (sales: LeadSales) => void;
  onWords?: (words: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const run = async (title: string, ask: () => Promise<LeadSales>) => {
    setBusy(true);
    try {
      onSales(await ask());
    } catch (error) {
      failed(title, error);
    } finally {
      setBusy(false);
    }
  };
  const words = messageOf(link);
  return (
    <li>
      <LinkIcon link={link} />
      <div>
        <strong>{linkWords(link)}</strong>
        <small>{linkAbout(link)}</small>
      </div>
      {canEdit && (link.state === "open" || link.state === "part") ? (
        <div className={styles.acts}>
          {onWords ? (
            <HeroCall
              phone={false}
              data-sx-feature="lead_pay_into_chat"
              onClick={() => onWords(words)}
            >
              Put it in the chat
            </HeroCall>
          ) : (
            <HeroCall
              mark={<WhatsAppMark />}
              data-sx-feature="lead_pay_send"
              onClick={() =>
                window.open(
                  phone
                    ? whatsappHref(phone, words)
                    : `https://wa.me/?text=${encodeURIComponent(words)}`,
                  "_blank",
                  "noopener",
                )
              }
            >
              Send
            </HeroCall>
          )}
          <button
            type="button"
            className={styles.disc}
            aria-label="Copy the link"
            data-sx-feature="lead_pay_copy"
            onClick={() =>
              void navigator.clipboard.writeText(link.url).then(
                () =>
                  notify({
                    id: "pay-copied",
                    tone: "success",
                    title: "Copied",
                    timeout: 2000,
                  }),
                (error: unknown) => failed("Not copied", error),
              )
            }
          >
            <Copy size={20} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={styles.disc}
            aria-label="Check now"
            aria-busy={busy}
            disabled={busy}
            data-sx-feature="lead_pay_look"
            onClick={() =>
              void run("Not checked", () => lookAtLink(lead, link.link_id))
            }
          >
            <RefreshCw size={20} aria-hidden="true" />
          </button>
        </div>
      ) : null}
      {canEdit && link.state === "open" ? (
        <button
          type="button"
          className={styles.end}
          disabled={busy}
          data-sx-feature="lead_pay_end"
          onClick={() =>
            void run("Not ended", () => endLink(lead, link.link_id))
          }
        >
          End this link
        </button>
      ) : null}
    </li>
  );
}
