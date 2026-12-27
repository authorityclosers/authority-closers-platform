"use client";

/**
 * Who owes money, put in three ways: the list the company has, one customer
 * typed in, or a sale that isn't fully paid yet.
 */

import {
  ChevronLeft,
  ChevronRight,
  FileSpreadsheet,
  Trophy,
  UserPlus,
} from "lucide-react";
import { useEffect, useState } from "react";

import { displayName } from "../../display-name";
import { notify } from "../../notice-center";
import { useBackClose } from "../../ui/back-close";
import { ActionList, ActionRow, SkeletonRow } from "../../ui/kit";
import { Sheet } from "../../ui/sheet";
import { DueForm, type DueDraft } from "./due-form";
import { ListFlow } from "./list-flow";
import { addDue, MoneyError, readSold, type SoldLead } from "./money-client";
import { dayWords, rowRupees, rupees, today } from "./money-words";
import { sayFailed } from "./person-sheet";
import styles from "./person-sheet.module.css";
import { useHere } from "./use-here";
import { useOnce } from "./use-once";

/** The list shows so many; the page says one more when there are more. */
const SOLD_SHOWN = 200;

type Step = "ways" | "list" | "one" | "sold" | { sale: SoldLead };

export function AddSheet({
  open,
  canManage,
  sold,
  onClose,
  onAdded,
}: {
  open: boolean;
  /** A file changes many customers at once: managers only. */
  canManage: boolean;
  /** Sales with nothing put in yet. */
  sold: number;
  me: string | null;
  onClose: () => void;
  onAdded: () => void;
}) {
  const first: Step = canManage || sold ? "ways" : "one";
  const [step, setStep] = useState<Step>(first);
  const [was, setWas] = useState(open);
  // Each opening starts anew, also right after the last one was closed.
  const [round, setRound] = useState(0);
  if (was !== open) {
    setWas(open);
    if (open) {
      setStep(first);
      setRound((value) => value + 1);
    }
  }
  const back = step !== first;
  const up = () => setStep(typeof step === "object" ? "sold" : first);
  // The phone's own Back goes one step up, as the arrow does.
  useBackClose(open && back, up);
  const title =
    step === "ways"
      ? "Who has to pay?"
      : step === "list"
        ? "Your list"
        : step === "sold"
          ? "Sold, not fully paid"
          : typeof step === "object"
            ? displayName(step.sale.name)
            : "One customer";
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={title}
      lead={
        back ? (
          <button
            type="button"
            className={styles.back}
            aria-label="Back"
            data-sx-feature="money_add_back"
            onClick={up}
          >
            <ChevronLeft size={22} aria-hidden="true" />
          </button>
        ) : undefined
      }
      className={styles.sheet}
      data-sx-feature="money_add"
    >
      <div
        key={`${round} ${typeof step === "object" ? step.sale.lead_id : step}`}
        className={styles.view}
        data-step={back ? "" : undefined}
      >
        {step === "ways" ? (
          <ActionList label="Who has to pay?">
            {canManage ? (
              <ActionRow
                icon={<FileSpreadsheet size={20} />}
                title="Your Excel or CSV list"
                note="As you have it, from Tally too"
                data-sx-feature="money_add_list"
                onClick={() => setStep("list")}
              />
            ) : null}
            <ActionRow
              icon={<UserPlus size={20} />}
              title="One customer"
              note="Name, amount and day"
              data-sx-feature="money_add_one"
              onClick={() => setStep("one")}
            />
            {sold ? (
              <ActionRow
                icon={<Trophy size={20} />}
                title="From your sold leads"
                note={`${sold > SOLD_SHOWN ? `${SOLD_SHOWN}+` : sold} without an amount to pay`}
                data-sx-feature="money_add_sold"
                onClick={() => setStep("sold")}
              />
            ) : null}
          </ActionList>
        ) : step === "list" ? (
          <ListFlow onChanged={onAdded} onDone={onClose} />
        ) : step === "sold" ? (
          <Sold onPick={(sale) => setStep({ sale })} />
        ) : (
          <One
            sale={typeof step === "object" ? step.sale : null}
            onAdded={onAdded}
            onDone={onClose}
          />
        )}
      </div>
    </Sheet>
  );
}

function One({
  sale,
  onAdded,
  onDone,
}: {
  sale: SoldLead | null;
  onAdded: () => void;
  onDone: () => void;
}) {
  const here = useHere();
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const once = useOnce();
  const save = async (draft: DueDraft) => {
    setBusy(true);
    try {
      const made = await addDue({
        command_id: once.mark(sale?.lead_id, name.trim(), phone.trim(), draft),
        ...(sale
          ? { lead_id: sale.lead_id, source: "sale" as const }
          : { name: name.trim(), phone: phone.trim() || undefined }),
        amount: draft.amount,
        due: draft.due,
        what: draft.what || null,
      });
      notify({
        id: "money-added",
        tone: "success",
        title: `${rupees(draft.amount)} from ${displayName(made.person.name)}`,
        message: draft.due ? `By ${dayWords(draft.due)}` : undefined,
        timeout: 4000,
      });
      onAdded();
      if (here.current) onDone();
    } catch (error) {
      once.failed(error);
      setBusy(false);
      sayFailed("Not added", error);
    }
  };
  return (
    <DueForm
      start={{ amount: sale?.amount ?? null, due: null, what: "" }}
      busy={busy}
      save="Add"
      ready={sale !== null || name.trim().length > 0}
      onSave={(draft) => void save(draft)}
      before={
        sale ? null : (
          <>
            <label className={styles.field}>
              <span>Their name</span>
              <input
                autoComplete="off"
                maxLength={200}
                placeholder="Joshi Dairy"
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <label className={styles.field}>
              <span>WhatsApp number</span>
              <input
                type="tel"
                autoComplete="off"
                maxLength={40}
                placeholder="98765 43210"
                value={phone}
                onChange={(event) => setPhone(event.target.value)}
              />
            </label>
          </>
        )
      }
    />
  );
}

function Sold({ onPick }: { onPick: (lead: SoldLead) => void }) {
  const [read, setRead] = useState<SoldLead[] | string | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    readSold(controller.signal).then(
      ({ leads }) => setRead(leads),
      (error) => {
        if (!controller.signal.aborted)
          setRead(
            error instanceof MoneyError ? error.message : "It didn’t load.",
          );
      },
    );
    return () => controller.abort();
  }, [round]);
  if (read === null)
    return (
      <div aria-busy="true">
        {[0, 1, 2].map((row) => (
          <SkeletonRow key={row} />
        ))}
      </div>
    );
  if (typeof read === "string")
    return (
      <div className={styles.failed}>
        <p>{read}</p>
        <button
          type="button"
          className={styles.quiet}
          data-sx-feature="money_add_sold_retry"
          onClick={() => {
            setRead(null);
            setRound((value) => value + 1);
          }}
        >
          Try again
        </button>
      </div>
    );
  if (!read.length)
    return <p className={styles.note}>Every sale has its amount already.</p>;
  return (
    <ul className={styles.list}>
      {read.map((lead) => (
        <li key={lead.lead_id}>
          <button
            type="button"
            className={styles.row}
            data-sx-feature="money_sold_pick"
            onClick={() => onPick(lead)}
          >
            <span>
              <strong>{displayName(lead.name)}</strong>
              {lead.won_at ? (
                <small>
                  <span>
                    sold {dayWords(today(new Date(lead.won_at).getTime()))}
                  </span>
                  {lead.owner_name ? (
                    <span>by {displayName(lead.owner_name)}</span>
                  ) : null}
                </small>
              ) : null}
            </span>
            {lead.amount ? <b>{rowRupees(lead.amount)}</b> : null}
            <ChevronRight size={18} aria-hidden="true" />
          </button>
        </li>
      ))}
    </ul>
  );
}
