"use client";

/**
 * After Google's own sign-in: one choice of account, one statement, one button.
 * It turns on all three at once: its lead forms bring leads here, your stages go
 * back, and what each campaign costs is read. Google asks every advertiser to
 * have people's consent for that (its EU user consent policy names it; India's
 * data protection law asks it of everyone), so the button waits for the yes.
 */
import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";

import { notify } from "../notice-center";
import { tick } from "../ui/haptics";
import { Button, Skeleton } from "../ui/kit";
import { Sheet } from "../ui/sheet";
import {
  readGoogleAccounts,
  said,
  startGoogle,
  type Board,
  type Days,
  type GoogleAccount,
} from "./campaigns-client";
import styles from "./google-sheet.module.css";

/** Words for the company's own forms, ready to paste. */
export const FORM_WORDS =
  "By sending this form I agree to be contacted, and that my phone number and email may be shared in scrambled form with Google and Meta to measure their ads. I can take this back any time by telling you.";

export function GoogleSheet({
  open,
  days,
  onClose,
  onDone,
}: {
  open: boolean;
  days: Days;
  onClose: () => void;
  onDone: (board: Board) => void;
}) {
  const [accounts, setAccounts] = useState<GoogleAccount[] | null>(null);
  const [wrong, setWrong] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [told, setTold] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!open) return;
    let here = true;
    readGoogleAccounts().then(
      ({ accounts: found }) => {
        if (!here) return;
        setAccounts(found);
        setWrong(null);
        const first = found.find((item) => item.active) ?? found[0];
        setPicked((now) =>
          found.some((item) => item.customerId === now)
            ? now
            : found.length === 1 || first?.active
              ? (first?.customerId ?? null)
              : null,
        );
      },
      (reason: unknown) => {
        if (here) setWrong(said(reason));
      },
    );
    return () => {
      here = false;
    };
  }, [open]);
  const account = accounts?.find((item) => item.customerId === picked);
  const start = async () => {
    if (!account || busy) return;
    setBusy(true);
    setWrong(null);
    try {
      const board = await startGoogle(account, days);
      onDone(board);
      notify({
        id: "campaigns-google",
        tone: "success",
        title: "Google Ads is connected",
        message:
          "Its leads come in, and your lead stages go back. The first one can take about 6 hours.",
        timeout: 7000,
      });
    } catch (reason) {
      setWrong(said(reason));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Which account runs your ads?"
      wide="center"
      data-sx-feature="campaigns_google_sheet"
      footer={
        <Button
          variant="primary"
          className={styles.start}
          disabled={!account || !told || busy}
          data-sx-feature="campaigns_google_start"
          onClick={() => void start()}
        >
          {busy ? "Connecting…" : "Connect this account"}
        </Button>
      }
    >
      <div className={styles.body}>
        {accounts === null && !wrong ? (
          <div className={styles.accounts} aria-busy="true">
            <span className={styles.account}>
              <Skeleton width={180} height={18} />
            </span>
          </div>
        ) : accounts?.length ? (
          <div
            className={styles.accounts}
            role="radiogroup"
            aria-label="Google Ads account"
          >
            {accounts.map((item) => (
              <button
                key={item.customerId}
                type="button"
                role="radio"
                aria-checked={item.customerId === picked}
                className={styles.account}
                data-sx-feature="campaigns_google_account"
                onClick={() => {
                  tick();
                  setPicked(item.customerId);
                }}
              >
                <span>
                  <strong>{item.name || "Google Ads"}</strong>
                  <small>
                    {item.customerId.replace(
                      /^(\d{3})(\d{3})(\d+)$/,
                      "$1-$2-$3",
                    )}
                    {item.test ? ", test account" : ""}
                  </small>
                </span>
                <i aria-hidden="true">
                  <Check size={16} strokeWidth={3} />
                </i>
              </button>
            ))}
          </div>
        ) : accounts ? (
          <p className={styles.none}>
            This Google sign-in has no Ads account. Sign in again with the one
            that runs your ads.
          </p>
        ) : null}
        <label className={styles.told}>
          <input
            type="checkbox"
            checked={told}
            data-sx-feature="campaigns_google_consent"
            onChange={(event) => {
              tick();
              setTold(event.target.checked);
            }}
          />
          <i aria-hidden="true">
            <Check size={16} strokeWidth={3} />
          </i>
          <span>
            People who fill my forms are told, and agree, that their phone and
            email help measure my ads.
          </span>
        </label>
        <p className={styles.fine}>
          Google gets the ad click, the lead’s stage and a scrambled phone and
          email. Never a name, a call or a chat.
        </p>
        <button
          type="button"
          className={styles.copy}
          data-sx-feature="campaigns_google_words"
          onClick={() => {
            void navigator.clipboard?.writeText(FORM_WORDS).then(
              () => setCopied(true),
              () => undefined,
            );
          }}
        >
          {copied ? (
            <Check size={16} aria-hidden="true" />
          ) : (
            <Copy size={16} aria-hidden="true" />
          )}
          {copied
            ? "Copied. Put it above your form’s button."
            : "Copy these words for your form"}
        </button>
        {wrong ? (
          <p className={styles.wrong} role="alert">
            {wrong}
          </p>
        ) : null}
      </div>
    </Sheet>
  );
}
