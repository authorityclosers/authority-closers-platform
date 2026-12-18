"use client";

/**
 * A lead's money (owner, 19 Dec 2026): one line on the lead once there is a
 * payment, or once Won waits for one, and a sheet with each payment and where a
 * new one is recorded. An owner, admin or manager recording one has seen the
 * money; a seller's waits for them.
 */
import { ChevronRight, IndianRupee } from "lucide-react";
import { useEffect, useState } from "react";

import { notify } from "../notice-center";
import { PaymentItem } from "../settings/payment-item";
import items from "../settings/payment-item.module.css";
import {
  decidePayment,
  methodWords,
  money,
  readLeadPayments,
  recordPayment,
  typedAmount,
  type LeadPayments,
  type Payment,
  type PayMethod,
} from "../settings/payments-client";
import { Button, Field, Segmented, SkeletonRow } from "../ui/kit";
import { Sheet } from "../ui/sheet";
import { commandId, readLead, type LeadDetail } from "./leads-client";
import styles from "./lead-payments.module.css";

const METHODS: PayMethod[] = ["upi", "bank", "cash", "card"];
const SHORT: Partial<Record<PayMethod, string>> = { bank: "Bank" };

/** "₹199 paid", "₹199 to check", or that Won waits for one. */
export function paidWords(payments: NonNullable<LeadDetail["payments"]>) {
  if (payments.received_minor > 0)
    return {
      title: `${money(payments.received_minor)} paid`,
      note: payments.won_locked
        ? "Won needs more than this"
        : payments.waiting
          ? `${payments.waiting} more to check`
          : null,
    };
  if (payments.waiting)
    return { title: "Payment to check", note: "Not confirmed yet" };
  return {
    title: payments.count ? "No money received" : "Not paid yet",
    note: payments.won_locked ? "Won needs a confirmed payment" : null,
  };
}

export function LeadPaymentsLine({
  payments,
  onOpen,
}: {
  payments: LeadDetail["payments"];
  onOpen: () => void;
}) {
  if (!payments) return null;
  const words = paidWords(payments);
  return (
    <button
      type="button"
      className={styles.line}
      data-paid={payments.received_minor > 0 ? "" : undefined}
      data-sx-feature="lead_payments_open"
      aria-haspopup="dialog"
      onClick={onOpen}
    >
      <span className={styles.mark} aria-hidden="true">
        <IndianRupee size={18} />
      </span>
      <span className={styles.words}>
        <strong>{words.title}</strong>
        {words.note ? <small>{words.note}</small> : null}
      </span>
      <ChevronRight size={18} aria-hidden="true" />
    </button>
  );
}

export function LeadPaymentsSheet({
  open,
  leadId,
  canRecord,
  confirms,
  onClose,
  onChanged,
}: {
  open: boolean;
  leadId: string;
  canRecord: boolean;
  /** Recording it means the money was seen (owners, admins, managers). */
  confirms: boolean;
  onClose: () => void;
  onChanged: (detail: LeadDetail) => void;
}) {
  const [seen, setSeen] = useState<LeadPayments | null>(null);
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState<PayMethod>("upi");
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  // The same try sent twice is one payment.
  const [command, setCommand] = useState(commandId);
  useEffect(() => {
    if (!open) return;
    const control = new AbortController();
    readLeadPayments(leadId, control.signal).then(setSeen, () => {
      if (control.signal.aborted) return;
      notify({
        id: "lead-payments",
        tone: "error",
        title: "Payments did not load",
        message: "Open them again in a moment.",
      });
    });
    return () => control.abort();
  }, [open, leadId]);
  const typed = typedAmount(amount);
  const changed = () =>
    void readLead(leadId, undefined, true).then(onChanged, () => undefined);
  const problem = (reason: unknown) =>
    notify({
      id: "lead-payments",
      tone: "error",
      title: "Not saved",
      message: reason instanceof Error ? reason.message : "Try again.",
    });
  const save = () => {
    if (!typed || busy) return;
    setBusy(true);
    recordPayment(leadId, {
      command_id: command,
      amount: typed,
      method,
      reference: reference.trim() || undefined,
    })
      .then((next) => {
        setSeen(next);
        setAmount("");
        setReference("");
        setCommand(commandId());
        changed();
      }, problem)
      .finally(() => setBusy(false));
  };
  const decide = (payment: Payment, decision: "confirm" | "reject") => {
    setBusy(true);
    decidePayment(payment.payment_id, decision)
      .then(() => readLeadPayments(leadId))
      .then((next) => {
        setSeen(next);
        changed();
      }, problem)
      .finally(() => setBusy(false));
  };
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Payments"
      footer={
        canRecord ? (
          <Button
            variant="primary"
            className={styles.save}
            data-sx-feature="lead_payments_save"
            disabled={!typed || busy}
            aria-busy={busy || undefined}
            onClick={save}
          >
            {confirms ? "Money received" : "Send for a check"}
          </Button>
        ) : undefined
      }
    >
      <div className={styles.sheet}>
        {seen === null ? (
          <SkeletonRow />
        ) : seen.rows.length ? (
          <ul className={items.list} aria-label="Payments">
            {seen.rows.map((payment) => (
              <PaymentItem key={payment.payment_id} payment={payment}>
                {payment.status === "waiting" && payment.can_decide ? (
                  <>
                    <Button
                      data-sx-feature="lead_payments_confirm"
                      variant="primary"
                      disabled={busy}
                      onClick={() => decide(payment, "confirm")}
                    >
                      Received
                    </Button>
                    <Button
                      data-sx-feature="lead_payments_reject"
                      disabled={busy}
                      onClick={() => decide(payment, "reject")}
                    >
                      Not received
                    </Button>
                  </>
                ) : null}
              </PaymentItem>
            ))}
          </ul>
        ) : null}
        {canRecord ? (
          <div className={styles.form}>
            <Field label="Amount (₹)">
              <input
                data-sx-feature="lead_payments_amount"
                inputMode="decimal"
                autoComplete="off"
                maxLength={18}
                value={amount}
                aria-invalid={amount.trim() !== "" && typed === null}
                onChange={(event) => setAmount(event.target.value)}
              />
            </Field>
            <div className={styles.how}>
              <Segmented
                data-sx-feature="lead_payments_method"
                telemetryValues={["upi", "bank", "cash", "card"]}
                label="How it was paid"
                value={method}
                onChange={setMethod}
                items={METHODS.map((key) => ({
                  key,
                  label: SHORT[key] ?? methodWords(key),
                }))}
              />
            </div>
            {method === "cash" ? null : (
              <Field label="UTR or payment id (optional)">
                <input
                  data-sx-feature="lead_payments_reference"
                  autoComplete="off"
                  autoCapitalize="characters"
                  maxLength={60}
                  value={reference}
                  onChange={(event) => setReference(event.target.value)}
                />
              </Field>
            )}
          </div>
        ) : null}
      </div>
    </Sheet>
  );
}
