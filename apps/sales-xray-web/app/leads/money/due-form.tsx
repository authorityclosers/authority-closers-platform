"use client";

/** An amount, the day it is due and what for: the same three everywhere. */

import { useState, type ReactNode } from "react";

import { HeroCall } from "../../dashboard/hero-call";
import {
  dayAfter,
  dayWords,
  figures,
  rupees,
  typedAmount,
} from "./money-words";
import styles from "./person-sheet.module.css";

export type DueDraft = { amount: number; due: string | null; what: string };

export function DueForm({
  start,
  busy,
  save,
  label = "How much is left to pay",
  before,
  ready = true,
  onSave,
  children,
}: {
  start?: { amount: number | null; due: string | null; what: string };
  busy: boolean;
  save: string;
  label?: string;
  /** Fields above the amount (who it is). */
  before?: ReactNode;
  /** Those fields are filled. */
  ready?: boolean;
  onSave: (draft: DueDraft) => void;
  children?: ReactNode;
}) {
  const [text, setText] = useState(() =>
    start?.amount ? figures(start.amount) : "",
  );
  const [day, setDay] = useState(start?.due ?? "");
  const [what, setWhat] = useState(start?.what ?? "");
  const amount = typedAmount(text);
  return (
    <form
      className={styles.view}
      onSubmit={(event) => {
        event.preventDefault();
        if (amount !== null && ready && !busy)
          onSave({ amount, due: day || null, what: what.trim() });
      }}
    >
      {before}
      <label className={styles.field}>
        <span>{label}</span>
        <input
          inputMode="decimal"
          autoComplete="off"
          placeholder="85,000"
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      </label>
      <label className={styles.field}>
        <span>By which day</span>
        <input
          type="date"
          max={dayAfter(3650)}
          value={day}
          onChange={(event) => setDay(event.target.value)}
        />
      </label>
      <label className={styles.field}>
        <span>For what, if you like</span>
        <input
          autoComplete="off"
          maxLength={120}
          placeholder="Second part, bill 204"
          value={what}
          onChange={(event) => setWhat(event.target.value)}
        />
      </label>
      <HeroCall
        type="submit"
        phone={false}
        disabled={amount === null || !ready || busy}
        data-sx-feature="money_due_save"
      >
        {amount !== null
          ? `${save} ${rupees(amount)}${day ? `, ${dayWords(day)}` : ""}`
          : save}
      </HeroCall>
      {children}
    </form>
  );
}
