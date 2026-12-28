"use client";

/**
 * Three ways onto the shelf: the website, the file the company has, by hand.
 * A file and a website are shown first as they were understood; nothing is
 * put in before the button, and it can be taken back.
 */

import {
  ChevronLeft,
  FileSpreadsheet,
  Globe,
  PencilLine,
  TriangleAlert,
} from "lucide-react";
import { useRef, useState } from "react";

import { HeroCall } from "../../dashboard/hero-call";
import { notify } from "../../notice-center";
import { SlideText } from "../../report-library/call-parts";
import { useBackClose } from "../../ui/back-close";
import { ActionList, ActionRow, Skeleton } from "../../ui/kit";
import { Sheet } from "../../ui/sheet";
import { rupees } from "../money/money-words";
import styles from "./bring-in.module.css";
import { Cover } from "./cover";
import { ProductForm } from "./product-form";
import form from "./product-sheet.module.css";
import {
  addProduct,
  checkFile,
  checkSite,
  newCommand,
  ProductsError,
  takeRows,
  type Found,
  type FoundList,
  type Line,
  type Picks,
  type ProductsData,
  type Taken,
} from "./products-client";

export type Way = "ways" | "file" | "site" | "hand";

/** What the server takes (http/request_limits.py MAX_PRICE_LIST_BYTES). */
const MOST_BYTES = 2 * 1024 * 1024;
const SHOWN = 60;
const FAULT: Record<string, string> = {
  no_name: "has no name",
  price: "has no price we can read",
  same_twice: "is twice in the list, with another price",
};
const COLUMN: Record<string, string> = {
  name: "Name",
  price: "Price",
  stock: "In stock",
  code: "Code",
  group: "Kind",
  words: "About it",
  link: "Page",
  picture: "Picture",
  version: "Version",
};
const things = (count: number) =>
  `${count} ${count === 1 ? "product" : "products"}`;
const wordsOf = (error: unknown) =>
  error instanceof ProductsError ? error.message : "It wasn’t read. Try again.";

export function BringIn({
  way,
  priceList,
  onWay,
  onTaken,
  onAdded,
}: {
  way: Way | null;
  priceList: readonly Line[];
  onWay: (way: Way | null) => void;
  onTaken: (done: Taken) => void;
  onAdded: (page: ProductsData, name: string) => void;
}) {
  const [last, setLast] = useState<Way>("ways");
  // Opened from the list of ways: Back returns there.
  const [stepped, setStepped] = useState(false);
  if (way && way !== last) setLast(way);
  const shown = way ?? last;
  const back = stepped && shown !== "ways";
  const up = () => {
    setStepped(false);
    onWay("ways");
  };
  useBackClose(way !== null && back, up);
  const close = () => {
    setStepped(false);
    onWay(null);
  };
  const go = (next: Way) => {
    setStepped(true);
    onWay(next);
  };
  return (
    <Sheet
      open={way !== null}
      onClose={close}
      title={
        shown === "ways"
          ? "Onto the shelf"
          : shown === "file"
            ? "Your price list"
            : shown === "site"
              ? "Your website"
              : "By hand"
      }
      lead={
        back ? (
          <button
            type="button"
            className={form.back}
            aria-label="Back"
            data-sx-feature="products_bring_back"
            onClick={up}
          >
            <ChevronLeft size={22} aria-hidden="true" />
          </button>
        ) : undefined
      }
      data-sx-feature="products_bring"
    >
      {way === null && shown === "ways" ? null : shown === "ways" ? (
        <ActionList label="Onto the shelf">
          <ActionRow
            icon={<Globe size={20} />}
            title="Your website"
            note="Pictures and prices come along"
            data-sx-feature="products_way_site"
            onClick={() => go("site")}
          />
          <ActionRow
            icon={<FileSpreadsheet size={20} />}
            title="Your price list"
            note="Excel or CSV, as you have it"
            data-sx-feature="products_way_file"
            onClick={() => go("file")}
          />
          <ActionRow
            icon={<PencilLine size={20} />}
            title="By hand"
            note="A name and a price"
            data-sx-feature="products_way_hand"
            onClick={() => go("hand")}
          />
        </ActionList>
      ) : shown === "hand" ? (
        <ByHand priceList={priceList} onAdded={onAdded} />
      ) : (
        <FromList key={shown} from={shown} onTaken={onTaken} />
      )}
    </Sheet>
  );
}

function ByHand({
  priceList,
  onAdded,
}: {
  priceList: readonly Line[];
  onAdded: (page: ProductsData, name: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const command = useRef<{ said: string; id: string } | null>(null);
  return (
    <ProductForm
      prices={priceList}
      busy={busy}
      save="Put it on the shelf"
      onSave={(parts) => {
        // The same try after a lost answer is done once.
        const said = JSON.stringify(parts);
        if (command.current?.said !== said)
          command.current = { said, id: newCommand() };
        setBusy(true);
        addProduct({ ...parts, command_id: command.current.id }).then(
          (page) => onAdded(page, parts.name.replace(/\s+/g, " ")),
          (error: unknown) => {
            setBusy(false);
            notify({
              id: "products-failed",
              tone: "error",
              title: "Not on the shelf yet",
              message: wordsOf(error),
            });
          },
        );
      }}
    />
  );
}

function FromList({
  from,
  onTaken,
}: {
  from: "file" | "site";
  onTaken: (done: Taken) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [address, setAddress] = useState("");
  const [tab, setTab] = useState<string | null>(null);
  const [picks, setPicks] = useState<Picks>({});
  const [found, setFound] = useState<FoundList | null>(null);
  const [off, setOff] = useState<ReadonlySet<number>>(new Set());
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [all, setAll] = useState(false);
  const turn = useRef(0);
  const command = useRef(newCommand());

  const look = async (read: () => Promise<FoundList>) => {
    const mine = ++turn.current;
    command.current = newCommand();
    setBusy(true);
    setProblem(null);
    try {
      const answer = await read();
      if (mine !== turn.current) return;
      setFound(answer);
      setTab(answer.tab);
      setOff(new Set());
      setAll(false);
    } catch (error) {
      if (mine === turn.current) setProblem(wordsOf(error));
    } finally {
      if (mine === turn.current) setBusy(false);
    }
  };
  const choose = (next: File | undefined) => {
    if (!next) return;
    setFile(next);
    setPicks({});
    setFound(null);
    if (next.size > MOST_BYTES) {
      setProblem("This file is over 2 MB. Split the list in two.");
      return;
    }
    void look(() => checkFile(next, null, {}));
  };
  const chosen = (found?.rows ?? []).filter(
    (row, at) => row.fate !== "same" && !off.has(at),
  );
  const fresh = chosen.filter((row) => row.fate === "new").length;
  const full = found !== null && fresh > found.room;
  const put = async () => {
    if (!chosen.length || busy || full) return;
    setBusy(true);
    try {
      onTaken(await takeRows(command.current, chosen));
    } catch (error) {
      setBusy(false);
      setProblem(wordsOf(error));
    }
  };

  return (
    <div className={styles.flow}>
      {from === "file" ? (
        <>
          <input
            ref={input}
            type="file"
            hidden
            accept=".xlsx,.csv,.tsv,.txt"
            onChange={(event) => {
              choose(event.target.files?.[0]);
              event.target.value = "";
            }}
          />
          {!found && !busy ? (
            <button
              type="button"
              className={styles.drop}
              data-sx-feature="products_file_choose"
              onClick={() => input.current?.click()}
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => {
                event.preventDefault();
                choose(event.dataTransfer.files[0]);
              }}
            >
              <FileSpreadsheet size={44} strokeWidth={1.5} aria-hidden="true" />
              <strong>Choose the file</strong>
              <span>
                Excel or CSV, up to 2 MB. A column like “100+” is a price for
                many.
              </span>
            </button>
          ) : null}
        </>
      ) : found ? null : (
        <form
          className={form.form}
          onSubmit={(event) => {
            event.preventDefault();
            if (address.trim() && !busy)
              void look(() => checkSite(address.trim()));
          }}
        >
          <label className={form.field}>
            <span>Address of your shop, or of one product</span>
            <input
              inputMode="url"
              autoCapitalize="none"
              autoComplete="url"
              spellCheck={false}
              maxLength={500}
              placeholder="yourshop.in"
              value={address}
              onChange={(event) => setAddress(event.target.value)}
            />
          </label>
          {busy ? null : (
            <HeroCall
              type="submit"
              phone={false}
              disabled={!address.trim()}
              data-sx-feature="products_site_look"
            >
              Look
            </HeroCall>
          )}
        </form>
      )}
      {problem ? (
        <p className={form.problem} role="alert">
          {problem}
        </p>
      ) : null}
      {busy && !found ? (
        <div className={styles.rows} role="status" aria-label="Reading">
          {[0, 1, 2, 3].map((at) => (
            <span key={at} className={styles.row}>
              <Skeleton width={48} height={60} />
              <Skeleton width="74%" height={18} />
              <Skeleton width={56} height={18} />
            </span>
          ))}
        </div>
      ) : null}
      {found ? (
        <>
          <div className={styles.head}>
            <p>
              <b>{things(found.rows.length)}</b>
              <span>{found.host ?? file?.name}</span>
            </p>
            <button
              type="button"
              className={form.add}
              data-sx-feature="products_list_other"
              onClick={() => {
                setFound(null);
                setProblem(null);
                if (from === "file") input.current?.click();
              }}
            >
              Another
            </button>
          </div>
          {found.tabs.length > 1 ? (
            <label className={form.field}>
              <span>Sheet</span>
              <select
                value={tab ?? ""}
                data-sx-feature="products_list_tab"
                onChange={(event) => {
                  const next = event.target.value;
                  setPicks({});
                  if (file) void look(() => checkFile(file, next, {}));
                }}
              >
                {found.tabs.map((one) => (
                  <option key={one}>{one}</option>
                ))}
              </select>
            </label>
          ) : null}
          {found.headers.length ? (
            <div className={styles.columns}>
              {["name", "price"].map((part) => (
                <label key={part} className={form.field}>
                  <span>{COLUMN[part]}</span>
                  <select
                    value={
                      found.columns.find((one) => one.name === part)?.header ??
                      ""
                    }
                    disabled={busy}
                    data-sx-feature="products_list_column"
                    onChange={(event) => {
                      const next = { ...picks, [part]: event.target.value };
                      setPicks(next);
                      if (file) void look(() => checkFile(file, tab, next));
                    }}
                  >
                    <option value="">Not in the list</option>
                    {found.headers.map((one) => (
                      <option key={one}>{one}</option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          ) : null}
          <ul className={styles.rows} aria-label="What comes in">
            {(all ? found.rows : found.rows.slice(0, SHOWN)).map((row, at) => (
              <Row
                key={`${row.name}:${at}`}
                row={row}
                on={row.fate !== "same" && !off.has(at)}
                onTurn={() =>
                  setOff((now) => {
                    const next = new Set(now);
                    if (!next.delete(at)) next.add(at);
                    return next;
                  })
                }
              />
            ))}
          </ul>
          {!all && found.rows.length > SHOWN ? (
            <button
              type="button"
              className={form.add}
              data-sx-feature="products_list_all"
              onClick={() => setAll(true)}
            >
              Show all {found.rows.length}
            </button>
          ) : null}
          {found.left.length ? (
            <section className={styles.faults}>
              <h3>
                <TriangleAlert size={18} aria-hidden="true" />
                {found.left.length} can’t come in
              </h3>
              <ul>
                {found.left.slice(0, 12).map((one) => (
                  <li key={`${one.at}:${one.fault}`}>
                    <b>
                      {one.at ? `Row ${one.at}` : one.said || "One"}
                      {one.at && one.said ? `, ${one.said}` : ""}
                    </b>{" "}
                    {FAULT[one.fault] ?? "wasn’t understood"}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {full ? (
            <p className={form.problem}>
              There is room for {things(found.room)} more. Turn some off.
            </p>
          ) : null}
          <div className={styles.go}>
            <HeroCall
              phone={false}
              disabled={!chosen.length || busy || full}
              data-sx-feature="products_list_take"
              onClick={() => void put()}
            >
              {!chosen.length
                ? "Nothing new here"
                : fresh
                  ? `Put in ${things(chosen.length)}`
                  : `Change ${things(chosen.length)}`}
            </HeroCall>
          </div>
        </>
      ) : null}
    </div>
  );
}

function Row({
  row,
  on,
  onTurn,
}: {
  row: Found;
  on: boolean;
  onTurn: () => void;
}) {
  const own = row.prices[0]?.price ?? null;
  const versions = row.versions
    .map((one) => one.price)
    .filter((price): price is number => price !== null);
  const price = own ?? (versions.length ? Math.min(...versions) : null);
  const more = [
    row.fate === "same" ? "here already" : null,
    row.prices.length > 1
      ? `${rupees(row.prices.at(-1)!.price)} from ${row.prices.at(-1)!.from.toLocaleString("en-IN")}`
      : null,
    row.versions.length ? `${row.versions.length} versions` : null,
    row.rounded ? "rounded to rupees" : null,
  ].filter(Boolean);
  return (
    <li>
      <button
        type="button"
        className={styles.row}
        aria-pressed={on}
        disabled={row.fate === "same"}
        data-sx-feature="products_list_row"
        onClick={onTurn}
      >
        <Cover small id={row.name} name={row.name} picture={null} quiet={!on} />
        <span className={styles.name}>
          <strong>
            <SlideText>{row.name}</SlideText>
          </strong>
          {more.length ? <small>{more.join(", ")}</small> : null}
        </span>
        <b>
          {row.was !== null && row.was !== price ? (
            <del>{rupees(row.was)}</del>
          ) : null}
          {price === null ? "no price" : rupees(price)}
        </b>
      </button>
    </li>
  );
}
