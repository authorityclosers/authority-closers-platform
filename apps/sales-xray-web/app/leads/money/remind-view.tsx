"use client";

/**
 * A kind reminder as it will arrive: the words, the language, and one button.
 * The server writes the words and says whether they may go now; where the
 * company's own number can't send, the person's own WhatsApp opens with them.
 */

import { Phone } from "lucide-react";
import { QRCodeCanvas } from "qrcode.react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { HeroCall, WhatsAppMark } from "../../dashboard/hero-call";
import { displayName } from "../../display-name";
import { useIPhoneApp } from "../../in-app-client";
import { notify } from "../../notice-center";
import { Segmented, Skeleton } from "../../ui/kit";
import {
  MoneyError,
  readAsk,
  remind,
  saidReminded,
  type Ask,
  type Language,
  type MoneySettings,
  type PersonMoney,
} from "./money-client";
import { upiLink } from "./money-words";
import { SameQuestion } from "./same-question";
import { sayFailed } from "./say-failed";
import knob from "../../ui/knob.module.css";
import styles from "./person-sheet.module.css";
import { pngBytes, qrPicture } from "./qr-picture";
import { useOnce } from "./use-once";

const NAMES: Record<Language, string> = {
  en: "English",
  hi: "हिन्दी",
  mr: "मराठी",
};
/** Their own WhatsApp may send it; nothing is said to have gone. */
const BY_HAND = new Set(["number", "template", "day"]);

export function RemindView({
  money,
  setup,
  put,
  onSent,
  onCall,
}: {
  money: PersonMoney;
  setup: MoneySettings | null;
  /** What is left changed here: the reminder is written anew. */
  put: (next: PersonMoney) => void;
  onSent: (next: PersonMoney) => void;
  onCall: () => void;
}) {
  const { person } = money;
  const lead = person.lead_id;
  const iPhoneApp = useIPhoneApp();
  const [language, setLanguage] = useState<Language | null>(null);
  const [answer, setAnswer] = useState<{
    asked: Language | null;
    ask: Ask | null;
    words?: string;
  } | null>(null);
  const [again, setAgain] = useState(0);
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  // Their own WhatsApp was opened with the words: only they know if it went.
  const [own, setOwn] = useState(false);
  const once = useOnce();
  const code = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    readAsk(lead, language, controller.signal).then(
      (ask) => setAnswer({ asked: language, ask }),
      (error) => {
        if (controller.signal.aborted) return;
        setAnswer({
          asked: language,
          ask: null,
          words:
            error instanceof MoneyError ? error.message : "It didn’t load.",
        });
      },
    );
    return () => controller.abort();
  }, [lead, language, again, person.left]);
  // Another language keeps the last words until its own arrive.
  const ask = answer?.ask ?? null;
  const upi = ask?.upi && ask.payee ? { upi: ask.upi, payee: ask.payee } : null;
  const withQr = Boolean(ask?.with_qr && upi && !iPhoneApp);
  const link =
    ask && upi
      ? upiLink({ upi: upi.upi, payee: upi.payee, amount: ask.amount })
      : "";

  if (answer && !ask)
    return (
      <div className={styles.failed}>
        <p>{answer.words}</p>
        <button
          type="button"
          className={styles.quiet}
          data-sx-feature="money_remind_retry"
          onClick={() => {
            setAnswer(null);
            setAgain((count) => count + 1);
          }}
        >
          Try again
        </button>
      </div>
    );
  if (!ask)
    return (
      <div className={styles.view} aria-busy="true">
        <Skeleton width="100%" height={196} />
        <Skeleton width="100%" height={60} />
      </div>
    );

  const send = async () => {
    if (busy || !ask.can_send) return;
    setBusy(true);
    let picture: string | null = null;
    if (withQr && code.current && upi) {
      const drawn = qrPicture(code.current, {
        payee: upi.payee,
        amount: ask.amount,
        upi: upi.upi,
      });
      picture = drawn ? pngBytes(drawn) : null;
    }
    try {
      const done = await remind(lead, {
        command_id: once.mark(ask.language, agreed),
        language: ask.language,
        agreed,
        qr: picture,
        mark: ask.mark ?? null,
      });
      if (!done.sent) {
        once.done();
        setBusy(false);
        notify({
          id: "money-failed",
          tone: "error",
          title: "WhatsApp didn’t take it",
          message: done.problem ?? "Try again in a moment.",
        });
        return;
      }
      notify({
        id: "money-reminded",
        tone: "success",
        title: `Reminder sent to ${displayName(person.name)}`,
        timeout: 4000,
      });
      onSent(done.money);
    } catch (error) {
      once.failed(error);
      setBusy(false);
      sayFailed("Not sent", error);
      // Paid or changed by somebody meanwhile: the words and the QR as they are now.
      if (error instanceof MoneyError && error.status === 409)
        setAgain((count) => count + 1);
    }
  };
  const digits = person.phone?.replace(/\D/g, "") ?? "";
  const byHand = BY_HAND.has(ask.why ?? "") && ask.text && digits.length > 9;
  return (
    <div className={styles.view}>
      {person.same?.map((one) => (
        <SameQuestion key={one.pay_id} lead={lead} ask={one} onDone={put} />
      ))}
      {ask.text ? (
        <div className={styles.chat} data-off={ask.why ? "" : undefined}>
          <div className={styles.bubble}>
            {withQr ? (
              <QRCodeCanvas
                ref={code}
                value={link}
                size={560}
                level="M"
                marginSize={0}
                title="Payment QR"
              />
            ) : null}
            <p lang={ask.language}>{ask.text}</p>
          </div>
        </div>
      ) : null}
      {ask.languages.length > 1 ? (
        <div className={styles.across}>
          <Segmented<Language>
            label="Language"
            items={ask.languages.map((key) => ({ key, label: NAMES[key] }))}
            value={ask.language}
            onChange={setLanguage}
            data-sx-feature="money_remind_language"
          />
        </div>
      ) : null}
      {ask.needs_yes && ask.can_send ? (
        <label className={styles.yes}>
          <span>They agreed to get WhatsApp messages from you</span>
          <input
            type="checkbox"
            role="switch"
            className={knob.knob}
            checked={agreed}
            data-sx-feature="money_remind_agreed"
            onChange={(event) => setAgreed(event.target.checked)}
          />
        </label>
      ) : null}
      {ask.words ? (
        <p className={styles.note}>
          {byHand && own ? "Did it go to them?" : ask.words}
        </p>
      ) : null}
      {ask.can_send ? (
        <HeroCall
          mark={<WhatsAppMark />}
          disabled={busy || (ask.needs_yes && !agreed)}
          data-sx-feature="money_remind_send"
          onClick={() => void send()}
        >
          {busy ? "Sending" : "Send"}
        </HeroCall>
      ) : byHand && own ? (
        <HeroCall
          phone={false}
          disabled={busy}
          data-sx-feature="money_remind_own_sent"
          onClick={() => {
            setBusy(true);
            saidReminded(lead, once.mark("own")).then(onSent, (error) => {
              setBusy(false);
              sayFailed("Not saved", error);
            });
          }}
        >
          Yes, I sent it
        </HeroCall>
      ) : byHand ? (
        <a
          className={styles.go}
          href={`https://wa.me/${digits}?text=${encodeURIComponent(ask.text!)}`}
          target="_blank"
          rel="noreferrer"
          data-sx-feature="money_remind_own"
          onClick={() => setOwn(true)}
        >
          <WhatsAppMark />
          Send from your own WhatsApp
        </a>
      ) : person.phone_last4 && ask.why !== "night" ? (
        <HeroCall data-sx-feature="money_remind_call" onClick={onCall}>
          Call them
        </HeroCall>
      ) : null}
      {byHand && own ? (
        <button
          type="button"
          className={styles.quiet}
          disabled={busy}
          data-sx-feature="money_remind_own_again"
          onClick={() => setOwn(false)}
        >
          Not yet
        </button>
      ) : setup?.can_manage && ask.why === "number" ? (
        <Link className={styles.quiet} href="/settings/apps/whatsapp">
          Connect your company’s WhatsApp
        </Link>
      ) : setup?.can_manage && (ask.why === "template" || ask.why === "day") ? (
        <Link className={styles.quiet} href="/settings/apps/whatsapp">
          Make a payment reminder
        </Link>
      ) : byHand && person.phone_last4 ? (
        <button
          type="button"
          className={styles.quiet}
          data-sx-feature="money_remind_call"
          onClick={onCall}
        >
          <Phone size={18} aria-hidden="true" />
          Call them
        </button>
      ) : null}
    </div>
  );
}
