"use client";

/**
 * The QR to hold out to a customer: the amount, the code, who gets the money.
 * Made on this device from the company's own UPI address. We never see the
 * money, so nothing here says that it came: the person marks it.
 */

import { Check, Copy, Share2, X } from "lucide-react";
import { QRCodeCanvas } from "qrcode.react";
import {
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from "react";

import { HeroCall, WhatsAppMark } from "../../dashboard/hero-call";
import { displayName } from "../../display-name";
import { notify } from "../../notice-center";
import { useBackClose } from "../../ui/back-close";
import type { MoneySettings, PersonRow } from "./money-client";
import {
  figures,
  rupees,
  typedAmount,
  UPI_A_DAY,
  upiLink,
} from "./money-words";
import { pngFile, qrPicture } from "./qr-picture";
import styles from "./qr-screen.module.css";
import { UpiForm } from "./upi-form";

const never = () => () => {};
const canShare = () =>
  typeof navigator.share === "function" &&
  window.matchMedia("(pointer: coarse)").matches;

export function QrScreen({
  row,
  amount: start,
  setup,
  onSetup,
  onRetry,
  onClose,
  onSend,
  onPaid,
}: {
  row: PersonRow;
  amount: number;
  setup: MoneySettings | null;
  onSetup: (next: MoneySettings) => void;
  /** The company's address didn't load: read it again. */
  onRetry: () => void;
  onClose: () => void;
  onSend: () => void;
  onPaid: (amount: number) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const code = useRef<HTMLCanvasElement>(null);
  const [text, setText] = useState(() => figures(start));
  const shares = useSyncExternalStore(never, canShare, () => false);
  useBackClose(true, onClose);
  useLayoutEffect(() => {
    const at = dialog.current;
    if (!at) return;
    at.showModal?.();
    if (!at.open) at.setAttribute("open", "");
    return () => {
      if (at.open) at.close?.();
    };
  }, []);
  const amount = typedAmount(text);
  const upi = setup?.upi && setup.payee ? setup : null;
  const link =
    upi && amount
      ? upiLink({ upi: upi.upi!, payee: upi.payee!, amount })
      : null;
  const name = displayName(row.name);
  const copy = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      notify({
        id: "money-link",
        tone: "success",
        title: "Payment link copied",
        timeout: 3000,
      });
    } catch {
      notify({
        id: "money-link",
        tone: "error",
        title: "Not copied",
        message: "Show them the QR instead.",
      });
    }
  };
  const share = async () => {
    if (!code.current || !upi || !amount) return;
    const drawn = qrPicture(code.current, {
      payee: upi.payee!,
      amount,
      upi: upi.upi!,
    });
    const file = drawn ? await pngFile(drawn) : null;
    if (!file || !navigator.canShare?.({ files: [file] })) return void copy();
    try {
      await navigator.share({ files: [file] });
    } catch {
      // They closed the share sheet.
    }
  };
  return (
    <dialog
      ref={dialog}
      className={styles.screen}
      aria-label={`Payment QR for ${name}`}
      data-sx-feature="money_qr"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <header className={styles.head}>
        <button
          type="button"
          aria-label="Close"
          data-sx-feature="money_qr_close"
          onClick={onClose}
        >
          <X size={26} aria-hidden="true" />
        </button>
        <span>{name}</span>
      </header>
      {!setup ? (
        <div className={styles.none}>
          <p className={styles.words}>Your UPI address didn’t load.</p>
          <HeroCall
            phone={false}
            data-sx-feature="money_qr_retry"
            onClick={onRetry}
          >
            Try again
          </HeroCall>
        </div>
      ) : !upi ? (
        <div className={styles.none}>
          <h2>Where should the money go?</h2>
          {setup.can_set_upi ? (
            <UpiForm setup={setup} onSaved={onSetup} />
          ) : (
            <p className={styles.words}>
              Ask your owner to put in the company’s UPI address. Then your QR
              is ready.
            </p>
          )}
        </div>
      ) : (
        <>
          <label
            className={styles.amount}
            style={{ "--signs": Math.max(4, text.length + 1) } as CSSProperties}
          >
            <span className={styles.heard}>Amount on the QR</span>
            <span aria-hidden="true">₹</span>
            <input
              inputMode="decimal"
              autoComplete="off"
              value={text}
              size={Math.max(2, text.length)}
              onFocus={(event) => event.target.select()}
              onChange={(event) => setText(event.target.value)}
            />
          </label>
          <div className={styles.code} data-off={link ? undefined : ""}>
            {link ? (
              <QRCodeCanvas
                ref={code}
                value={link}
                size={880}
                level="M"
                marginSize={0}
                title={`Pay ${rupees(amount!)} to ${upi.payee}`}
              />
            ) : (
              <span>Type the amount</span>
            )}
          </div>
          <p className={styles.words}>
            <strong>
              {amount !== null && amount > UPI_A_DAY
                ? "Many banks stop UPI at ₹1 lakh"
                : "Any UPI app can pay it"}
            </strong>
            <span>
              Goes straight to {upi.payee}, {upi.upi}
            </span>
          </p>
          <div className={styles.act}>
            <HeroCall
              mark={<Check strokeWidth={2.6} aria-hidden="true" />}
              data-sx-feature="money_qr_paid"
              onClick={() => onPaid(amount ?? row.left)}
            >
              They paid
            </HeroCall>
            {amount === row.left ? (
              <button
                type="button"
                className={styles.disc}
                aria-label="Send it on WhatsApp"
                data-sx-feature="money_qr_send"
                onClick={onSend}
              >
                <WhatsAppMark />
              </button>
            ) : null}
            <button
              type="button"
              className={styles.disc}
              aria-label={shares ? "Share the QR" : "Copy the payment link"}
              data-sx-feature="money_qr_share"
              disabled={!link}
              onClick={() => void (shares ? share() : copy())}
            >
              {shares ? (
                <Share2 size={22} aria-hidden="true" />
              ) : (
                <Copy size={22} aria-hidden="true" />
              )}
            </button>
          </div>
        </>
      )}
    </dialog>
  );
}
