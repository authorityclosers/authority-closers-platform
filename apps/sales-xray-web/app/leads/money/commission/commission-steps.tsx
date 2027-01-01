"use client";

/**
 * The owner's side of commission: how it is counted (asked once, in the set-up),
 * and one seller's percent, what they are owed, and "Paid" with day and
 * reference. The app moves no money.
 */

import { Percent, Undo2 } from "lucide-react";
import { useState } from "react";

import { HeroCall } from "../../../dashboard/hero-call";
import { MoneyError } from "../money-client";
import { dayWords, today } from "../money-words";
import { sayFailed } from "../person-sheet";
import sheet from "../person-sheet.module.css";
import { useOnce } from "../use-once";
import {
  markPaidOut,
  saveChoices,
  saveRule,
  undoPayout,
  type Choices,
  type CommissionPage,
  type Seller,
} from "./commission-client";
import { Lines, SumOf } from "./commission-parts";
import { profitRuleWords, speech } from "./profit-words";
import {
  payDayWords,
  percent,
  ruleWords,
  signed,
  typedPercent,
} from "./commission-words";
import styles from "./commission.module.css";

const PLAIN: Choices = {
  repeat: "customer",
  lasts: "always",
  web: true,
  fee_percent: 0,
};

function Pick<T extends string>({
  label,
  feature,
  value,
  options,
  onChange,
}: {
  label: string;
  feature: string;
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (next: T) => void;
}) {
  return (
    <div className={sheet.field} role="group" aria-label={label}>
      <span>{label}</span>
      <div className={styles.picks}>
        {options.map(([key, word]) => (
          <button
            key={key}
            type="button"
            aria-pressed={value === key}
            data-sx-feature={feature}
            onClick={() => onChange(key)}
          >
            {word}
          </button>
        ))}
      </div>
    </div>
  );
}

export function ChoicesForm({
  choices,
  label,
  turnsOn = false,
  profit = false,
  onSaved,
}: {
  choices: Choices | null;
  label: string;
  /** The set-up: saving switches it on. */
  turnsOn?: boolean;
  /** Somebody earns of the profit: who sees costs is asked too. */
  profit?: boolean;
  onSaved: (next: CommissionPage) => void;
}) {
  const [draft, setDraft] = useState(choices ?? PLAIN);
  const [fee, setFee] = useState(String(draft.fee_percent));
  const [busy, setBusy] = useState(false);
  const [fault, setFault] = useState<string | null>(null);
  const send = async (next: Parameters<typeof saveChoices>[0]) => {
    setBusy(true);
    setFault(null);
    try {
      onSaved(await saveChoices(next));
    } catch (error) {
      setFault(error instanceof MoneyError ? error.message : "Not saved.");
    } finally {
      setBusy(false);
    }
  };
  const save = () => {
    const fee_percent = typedPercent(fee || "0", 50);
    if (fee_percent === null) {
      setFault("Fees go from 0 to 50 %.");
      return;
    }
    void send({ ...draft, fee_percent, ...(turnsOn ? { on: true } : {}) });
  };
  return (
    <div className={sheet.view}>
      <Pick
        label="A repeat order is one from"
        feature="commission_choice_repeat"
        value={draft.repeat}
        options={[
          ["customer", "the same person"],
          ["business", "the same business"],
        ]}
        onChange={(repeat) => setDraft({ ...draft, repeat })}
      />
      <Pick
        label="Repeat orders earn for"
        feature="commission_choice_lasts"
        value={draft.lasts}
        options={[
          ["always", "always"],
          ["year", "1 year"],
          ["half_year", "6 months"],
        ]}
        onChange={(lasts) => setDraft({ ...draft, lasts })}
      />
      <Pick
        label="Orders from your website"
        feature="commission_choice_web"
        value={draft.web ? "yes" : "no"}
        options={[
          ["yes", "earn too"],
          ["no", "earn nothing"],
        ]}
        onChange={(web) => setDraft({ ...draft, web: web === "yes" })}
      />
      <label className={sheet.field}>
        <span>Payment fees to take off first, %</span>
        <input
          inputMode="decimal"
          value={fee}
          onChange={(event) => {
            setFee(event.target.value);
            setFault(null);
          }}
        />
      </label>
      {profit ? (
        <Pick
          label={speech().admins}
          feature="commission_choice_costs"
          value={draft.cost_admins ? "yes" : "no"}
          options={[
            ["no", speech().adminsNo],
            ["yes", speech().adminsYes],
          ]}
          onChange={(who) => setDraft({ ...draft, cost_admins: who === "yes" })}
        />
      ) : null}
      {fault ? (
        <p className={sheet.note} data-tone="late" role="alert">
          {fault}
        </p>
      ) : null}
      <HeroCall
        phone={false}
        disabled={busy}
        aria-busy={busy || undefined}
        data-sx-feature="commission_choices_save"
        onClick={save}
      >
        {busy ? "Saving…" : label}
      </HeroCall>
      {turnsOn ? null : (
        <button
          type="button"
          className={sheet.quiet}
          disabled={busy}
          data-sx-feature="commission_off"
          onClick={() => void send({ on: false })}
        >
          Switch commission off
        </button>
      )}
    </div>
  );
}

export type SellerStep = "seller" | "rule" | "pay";

export function SellerSteps({
  seller,
  step,
  onStep,
  onChanged,
}: {
  seller: Seller;
  step: SellerStep;
  onStep: (step: SellerStep) => void;
  onChanged: (next: Seller) => void;
}) {
  if (step === "rule")
    return (
      <RuleForm
        seller={seller}
        onSaved={(next) => {
          onChanged(next);
          onStep("seller");
        }}
      />
    );
  if (step === "pay" && seller.to_pay > 0)
    return (
      <PayForm
        seller={seller}
        onSaved={(next) => {
          onChanged(next);
          onStep("seller");
        }}
      />
    );
  return (
    <div className={sheet.view}>
      <SumOf seller={seller} own={false} />
      {seller.to_pay > 0 ? (
        <HeroCall
          phone={false}
          data-sx-feature="commission_pay_open"
          onClick={() => onStep("pay")}
        >
          I paid them
        </HeroCall>
      ) : null}
      {seller.rule ? (
        <p className={sheet.note}>
          {seller.rule.of === "profit"
            ? profitRuleWords(seller.rule)
            : ruleWords(seller.rule)}
        </p>
      ) : null}
      <button
        type="button"
        className={sheet.quiet}
        data-sx-feature="commission_rule_open"
        onClick={() => onStep("rule")}
      >
        <Percent size={18} aria-hidden="true" />
        {seller.rule ? "Change percent" : "Set percent"}
      </button>
      <Lines seller={seller} own={false} onChanged={onChanged} />
      {seller.payouts.length ? (
        <ul className={sheet.list} aria-label="Paid so far">
          {seller.payouts.map((one) => (
            <li key={one.payout_id} data-undone={one.undone ? "" : undefined}>
              <div className={sheet.row}>
                <span>
                  <strong>Paid {dayWords(one.day)}</strong>
                  {one.reference ? <small>{one.reference}</small> : null}
                </span>
                <b data-tone={one.undone ? undefined : "came"}>
                  {signed(one.amount)}
                </b>
                {one.undone ? null : (
                  <button
                    type="button"
                    className={sheet.small}
                    aria-label={`Take back ${signed(one.amount)}`}
                    data-sx-feature="commission_payout_undo"
                    onClick={() =>
                      undoPayout(one.payout_id).then(onChanged, (error) =>
                        sayFailed("Not taken back", error),
                      )
                    }
                  >
                    <Undo2 size={18} aria-hidden="true" />
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function RuleForm({
  seller,
  onSaved,
}: {
  seller: Seller;
  onSaved: (next: Seller) => void;
}) {
  const was = seller.rule;
  const [first, setFirst] = useState(was ? String(was.first_percent) : "");
  const [repeat, setRepeat] = useState(was ? String(was.repeat_percent) : "");
  const [start, setStart] = useState(today());
  const [payDay, setPayDay] = useState(was?.pay_day ?? 5);
  const [of, setOf] = useState(was?.of ?? "received");
  const say = speech();
  const [busy, setBusy] = useState(false);
  const [fault, setFault] = useState<string | null>(null);
  const save = async () => {
    const first_percent = typedPercent(first);
    const repeat_percent = typedPercent(repeat);
    if (first_percent === null || repeat_percent === null) {
      setFault("Write a percent from 0 to 100 in both.");
      return;
    }
    if (!start) {
      setFault("Pick the first day.");
      return;
    }
    setBusy(true);
    setFault(null);
    try {
      onSaved(
        await saveRule(seller.person_id, {
          first_percent,
          repeat_percent,
          start,
          pay_day: payDay,
          // Left out, it stays as it was.
          ...(of === (was?.of ?? "received") ? {} : { of }),
        }),
      );
    } catch (error) {
      setFault(error instanceof MoneyError ? error.message : "Not saved.");
      setBusy(false);
    }
  };
  const example = typedPercent(first);
  return (
    <div className={sheet.view} data-step="">
      <Pick
        label={say.of}
        feature="commission_rule_of"
        value={of}
        options={[
          ["received", say.received],
          ["profit", say.profit],
        ]}
        onChange={setOf}
      />
      {of === "profit" ? (
        <>
          <p className={sheet.note}>{say.honest}</p>
          <p className={sheet.note}>{say.where}</p>
        </>
      ) : null}
      <div className={styles.two}>
        <label className={sheet.field}>
          <span>First order, %</span>
          <input
            inputMode="decimal"
            value={first}
            onChange={(event) => setFirst(event.target.value)}
          />
        </label>
        <label className={sheet.field}>
          <span>Repeat order,{"\u00a0"}%</span>
          <input
            inputMode="decimal"
            value={repeat}
            onChange={(event) => setRepeat(event.target.value)}
          />
        </label>
      </div>
      {example ? (
        <p className={sheet.note}>
          {of === "profit" ? (
            say.example(percent(example), signed(1000), signed(example * 10))
          ) : (
            <>
              {percent(example)} of {signed(1000)} that came in is{" "}
              {signed(example * 10)}.
            </>
          )}
        </p>
      ) : null}
      <label className={sheet.field}>
        <span>Counts orders won from</span>
        <input
          type="date"
          value={start}
          onChange={(event) => setStart(event.target.value)}
        />
      </label>
      <label className={sheet.field}>
        <span>Paid each month on the</span>
        <select
          value={payDay}
          onChange={(event) => setPayDay(Number(event.target.value))}
        >
          {Array.from({ length: 31 }, (_, index) => index + 1).map((day) => (
            <option key={day} value={day}>
              {payDayWords(day)}
            </option>
          ))}
        </select>
      </label>
      {was ? (
        <p className={sheet.note}>Orders before that day keep the old rule.</p>
      ) : null}
      {fault ? (
        <p className={sheet.note} data-tone="late" role="alert">
          {fault}
        </p>
      ) : null}
      <HeroCall
        phone={false}
        disabled={busy}
        aria-busy={busy || undefined}
        data-sx-feature="commission_rule_save"
        onClick={() => void save()}
      >
        {busy ? "Saving…" : "Save"}
      </HeroCall>
    </div>
  );
}

function PayForm({
  seller,
  onSaved,
}: {
  seller: Seller;
  onSaved: (next: Seller) => void;
}) {
  const [day, setDay] = useState(today());
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  const [fault, setFault] = useState<string | null>(null);
  const once = useOnce();
  const save = async () => {
    setBusy(true);
    setFault(null);
    try {
      const next = await markPaidOut(seller.person_id, {
        command_id: once.mark(seller.to_pay, day, reference),
        day,
        reference: reference.trim() || null,
        amount: seller.to_pay,
      });
      once.done();
      onSaved(next);
    } catch (error) {
      once.failed(error);
      setFault(error instanceof MoneyError ? error.message : "Not saved.");
      setBusy(false);
    }
  };
  return (
    <div className={sheet.view} data-step="">
      <SumOf seller={seller} own={false} />
      <p className={sheet.note}>
        Pay them your own way, then note it here. No money moves from the app.
      </p>
      <label className={sheet.field}>
        <span>Day you paid</span>
        <input
          type="date"
          max={today()}
          value={day}
          onChange={(event) => setDay(event.target.value)}
        />
      </label>
      <label className={sheet.field}>
        <span>Reference</span>
        <input
          value={reference}
          maxLength={80}
          placeholder="UPI or bank number"
          onChange={(event) => setReference(event.target.value)}
        />
      </label>
      {fault ? (
        <p className={sheet.note} data-tone="late" role="alert">
          {fault}
        </p>
      ) : null}
      <HeroCall
        phone={false}
        disabled={busy || !day}
        aria-busy={busy || undefined}
        data-sx-feature="commission_pay_save"
        onClick={() => void save()}
      >
        {busy ? "Saving…" : `Note ${signed(seller.to_pay)} as paid`}
      </HeroCall>
    </div>
  );
}
