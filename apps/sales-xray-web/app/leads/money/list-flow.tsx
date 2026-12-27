"use client";

/**
 * The list a company has: chosen, shown as it was understood, then put in.
 * Nothing is saved before the button. Rows that can't come in say why, by
 * their number in the file; a row that is here already changes nothing.
 */

import { FileSpreadsheet, TriangleAlert } from "lucide-react";
import { useRef, useState } from "react";

import { HeroCall } from "../../dashboard/hero-call";
import { notify } from "../../notice-center";
import { Skeleton } from "../../ui/kit";
import {
  checkList,
  MoneyError,
  newCommand,
  takeList,
  undoList,
  type Fate,
  type ListCheck,
  type ListRow,
  type Picks,
} from "./money-client";
import { bigRupees, dayWords, rupees } from "./money-words";
import { sayFailed } from "./person-sheet";
import styles from "./list-flow.module.css";
import shared from "./person-sheet.module.css";
import { useHere } from "./use-here";

const MAX = 900 * 1024;
const SHOWN = 60;
const PARTS = [
  ["name", "Name"],
  ["phone", "Number"],
  ["amount", "Left to pay"],
  ["due", "By day"],
] as const;

/** What happens to a row, where it isn't simply new. */
const FATE: Partial<Record<Fate, string>> = {
  same: "here already",
  paid: "paid here already",
  taken_off: "removed here before",
  twice: "twice in the list",
  nothing: "nothing to pay",
};

const amounts = (count: number) =>
  `${count} ${count === 1 ? "amount" : "amounts"}`;
const people = (count: number) =>
  `${count} ${count === 1 ? "customer" : "customers"}`;

type Read = { tab: string | null; picks: Picks };
const AS_IT_IS: Read = { tab: null, picks: {} };

export function ListFlow({
  onChanged,
  onDone,
}: {
  /** The list went in, or came out again. */
  onChanged: () => void;
  onDone: () => void;
}) {
  const onScreen = useHere();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  // The sheet and columns the list on screen was read with: only a reading that
  // worked changes them, so what is put in is always what was shown.
  const [read, setRead] = useState<Read>(AS_IT_IS);
  const [check, setCheck] = useState<ListCheck | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [putting, setPutting] = useState(false);
  const [all, setAll] = useState(false);
  const [fresh, setFresh] = useState<number[]>([]);
  const turn = useRef(0);
  const wanted = useRef<Read>(AS_IT_IS);
  const command = useRef(newCommand());

  const look = async (next: File, way: Read) => {
    const mine = ++turn.current;
    wanted.current = way;
    command.current = newCommand();
    setBusy(true);
    setProblem(null);
    try {
      const answer = await checkList(next, way.tab, way.picks);
      if (mine !== turn.current) return;
      setRead(way);
      setCheck(answer);
      setFresh([]);
    } catch (error) {
      if (mine !== turn.current) return;
      setProblem(
        error instanceof MoneyError
          ? error.message
          : "It wasn’t read. Try again.",
      );
      wanted.current = read;
    } finally {
      if (mine === turn.current) setBusy(false);
    }
  };
  const choose = async (next: File | undefined) => {
    if (!next) return;
    const mine = ++turn.current;
    setBusy(false);
    setFile(null);
    setRead(AS_IT_IS);
    setCheck(null);
    setAll(false);
    if (next.size > MAX) {
      setProblem("This file is over 900 KB. Split the list in two.");
      return;
    }
    setBusy(true);
    setProblem(null);
    // Kept as it is now: a file saved again in Excel can't be sent any more, and
    // what goes in is what was shown.
    let held: File;
    try {
      held = new File([await next.arrayBuffer()], next.name, {
        type: next.type,
      });
    } catch {
      if (mine !== turn.current) return;
      setBusy(false);
      setProblem("It wasn’t read. Choose it again.");
      return;
    }
    if (mine !== turn.current) return;
    setFile(held);
    void look(held, AS_IT_IS);
  };
  const put = async () => {
    if (!file || !check || busy) return;
    setBusy(true);
    setPutting(true);
    try {
      const done = await takeList(
        file,
        read.tab,
        read.picks,
        check.digest,
        command.current,
        fresh,
      );
      notify({
        id: "money-list",
        tone: "success",
        // The second try of a list that went in counts its amounts, not its people.
        title: done.added
          ? `${done.people ? people(done.people) : amounts(done.added)}, ${rupees(done.rupees)}`
          : done.changed
            ? `${amounts(done.changed)} changed`
            : "This list is here already",
        ...(done.added || done.changed
          ? {
              message: "Your list is in",
              timeout: 9000,
              action: {
                label: "Undo",
                icon: "none" as const,
                run: () =>
                  void undoList(done.file_id, newCommand()).then(
                    onChanged,
                    (error) => sayFailed("Not taken back", error),
                  ),
              },
            }
          : {}),
      });
      onChanged();
      if (onScreen.current) onDone();
    } catch (error) {
      setBusy(false);
      setPutting(false);
      sayFailed("Your list isn’t in", error);
    }
  };

  const field = (
    <input
      ref={input}
      type="file"
      className={shared.heard}
      tabIndex={-1}
      aria-label="Your list"
      accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      onChange={(event) => {
        void choose(event.target.files?.[0]);
        event.target.value = "";
      }}
    />
  );
  if (!check)
    return (
      <>
        {field}
        {busy ? (
          <div className={shared.view} aria-busy="true">
            <Skeleton width="60%" height={40} />
            <Skeleton width="100%" height={132} />
            <Skeleton width="100%" height={220} />
          </div>
        ) : (
          <button
            type="button"
            className={styles.drop}
            data-sx-feature="money_list_choose"
            onClick={() => input.current?.click()}
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
              event.preventDefault();
              void choose(event.dataTransfer.files[0]);
            }}
          >
            <FileSpreadsheet size={44} strokeWidth={1.5} aria-hidden="true" />
            <strong>Choose your file</strong>
            <span>Excel or CSV. You see it before anything is saved.</span>
          </button>
        )}
        {problem ? (
          <p className={shared.note} role="alert" data-tone="late">
            {problem}
          </p>
        ) : null}
      </>
    );

  const faults = check.rows.filter((row) => row.fate === "fault");
  const maybe = check.rows.filter((row) => row.maybe_new);
  const fine = check.rows.filter(
    (row) => row.fate !== "fault" && row.fate !== "total" && !row.maybe_new,
  );
  const changed = check.counts.changed ?? 0;
  const said = maybe.filter((row) => fresh.includes(row.row));
  const changes = (check.counts.new ?? 0) + said.length + changed;
  const adds = said.reduce((sum, row) => sum + (row.amount ?? 0), check.adds);
  const who = (row: ListRow) => row.phone ?? row.name.trim().toLowerCase();
  const here = new Set(check.rows.filter((row) => row.fate === "new").map(who));
  const count =
    check.people + new Set(said.map(who).filter((one) => !here.has(one))).size;
  const nothing =
    check.counts.same || check.counts.paid
      ? "This list is here already."
      : check.columns.amount
        ? "Nobody has to pay in this list."
        : "Which column says what is left to pay?";
  const shown = all ? fine : fine.slice(0, SHOWN);
  return (
    <div className={styles.flow} aria-busy={busy || undefined}>
      {field}
      <div className={styles.sum}>
        <b>{count ? bigRupees(adds) : "Nothing new"}</b>
        <p>
          {[
            count ? `from ${people(count)}` : null,
            // Kept on one line of its own.
            changed
              ? `${amounts(changed)} changed`.replaceAll(" ", "\u00a0")
              : null,
          ]
            .filter(Boolean)
            .join(", ") || nothing}
        </p>
        <button
          type="button"
          disabled={busy}
          data-sx-feature="money_list_other"
          onClick={() => input.current?.click()}
        >
          Other file
        </button>
      </div>
      {check.tabs.length > 1 ? (
        <label className={shared.field}>
          <span>Sheet</span>
          <select
            value={read.tab ?? check.tab ?? ""}
            disabled={putting}
            onChange={(event) => {
              if (file) void look(file, { tab: event.target.value, picks: {} });
            }}
          >
            {check.tabs.map((one) => (
              <option key={one.name} value={one.name}>
                {one.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <div className={styles.columns}>
        {PARTS.map(([part, label]) => (
          <label key={part} className={shared.field}>
            <span>{label}</span>
            <select
              value={check.columns[part] ?? ""}
              disabled={putting}
              data-missing={
                part === "amount" && !check.columns.amount ? "" : undefined
              }
              onChange={(event) => {
                const { tab, picks } = wanted.current;
                const next = { ...picks, [part]: event.target.value };
                if (file) void look(file, { tab, picks: next });
              }}
            >
              <option value="">Not in my list</option>
              {check.headers.map((header) => (
                <option key={header} value={header}>
                  {header}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>
      {problem ? (
        <p className={shared.note} role="alert" data-tone="late">
          {problem}
        </p>
      ) : null}
      {faults.length ? (
        <section className={styles.faults} aria-label="Can't come in">
          <h3>
            <TriangleAlert size={18} aria-hidden="true" />
            {faults.length === 1
              ? "1 row can’t come in"
              : `${faults.length} rows can’t come in`}
          </h3>
          <ul>
            {faults.slice(0, all ? undefined : 5).map((row) => (
              <li key={row.row}>
                <span>
                  Row {row.row}
                  {row.name ? `, ${row.name}` : ""}
                </span>
                <span>{row.note}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {maybe.length ? (
        <section className={styles.maybe} aria-label="Maybe new">
          <h3>
            {maybe.length === 1
              ? "1 row looks like one from before"
              : `${maybe.length} rows look like ones from before`}
          </h3>
          <p>They don’t come in unless you say they are new.</p>
          <ul>
            {maybe.slice(0, all ? undefined : 5).map((row) => (
              <li key={row.row}>
                <span>
                  <b>
                    {row.name}, {rupees(row.amount ?? 0)}
                  </b>
                  <span>{row.note}</span>
                </span>
                <button
                  type="button"
                  aria-pressed={fresh.includes(row.row)}
                  aria-label={`${row.name}, ${rupees(row.amount ?? 0)} is new`}
                  disabled={busy}
                  data-sx-feature="money_list_new"
                  onClick={() => {
                    // Another answer is another request.
                    command.current = newCommand();
                    setFresh((now) =>
                      now.includes(row.row)
                        ? now.filter((one) => one !== row.row)
                        : [...now, row.row],
                    );
                  }}
                >
                  New
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {check.not_in_count ? (
        <section className={styles.away} aria-label="Not in this list">
          <h3>
            {check.not_in_count === 1
              ? "1 customer is not in this list"
              : `${check.not_in_count} customers are not in this list`}
          </h3>
          <p>They stay as they are. If they paid, mark it on their page.</p>
          <ul>
            {check.not_in.slice(0, all ? undefined : 5).map((one) => (
              <li key={one.lead_id}>
                <span>{one.name}</span>
                <span>{rupees(one.left)}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {check.truncated ? (
        <p className={shared.note}>
          Only the first {check.rows.length} rows are read. Put the rest in a
          second file.
        </p>
      ) : null}
      {changes ? (
        <HeroCall
          phone={false}
          disabled={busy}
          data-sx-feature="money_list_put"
          onClick={() => void put()}
        >
          {putting
            ? "Putting it in"
            : count
              ? `Put in ${people(count)}`
              : `Change ${amounts(changed)}`}
        </HeroCall>
      ) : null}
      <ul className={shared.list} aria-label="What was understood">
        {shown.map((row) => (
          <li key={row.row} data-quiet={FATE[row.fate] ? "" : undefined}>
            <Line row={row} />
          </li>
        ))}
      </ul>
      {!all &&
      (fine.length > SHOWN ||
        Math.max(faults.length, maybe.length, check.not_in.length) > 5) ? (
        <button
          type="button"
          className={shared.quiet}
          data-sx-feature="money_list_more"
          data-sx-kind="more"
          onClick={() => setAll(true)}
        >
          Show all {check.rows.length} rows
        </button>
      ) : null}
    </div>
  );
}

function Line({ row }: { row: ListRow }) {
  const parts = [
    FATE[row.fate],
    row.due ? dayWords(row.due) : null,
    row.phone?.replace(/^\+91(\d{5})(\d{5})$/, "$1 $2") ?? "no number",
    row.fate === "changed" && row.before !== null
      ? row.before === row.amount
        ? "new day"
        : `was ${rupees(row.before)}`
      : null,
    row.fate === "new" && row.already
      ? `owes ${rupees(row.already)} here besides`
      : null,
    row.note,
  ].filter(Boolean);
  return (
    <span className={shared.row}>
      <span>
        <strong>{row.name}</strong>
        <small>
          {parts.map((part) => (
            <span key={part}>{part}</span>
          ))}
        </small>
      </span>
      {row.amount ? <b>{rupees(row.amount)}</b> : null}
    </span>
  );
}
