// Ported from Vitals OS (Vitals Technology Pvt Ltd) ui-shell/kit, eb359fae4, for Authority Closers Sales X-Ray under the owner's instruction of 11 Dec 2026.
"use client";

import { CornerDownLeft, Search } from "lucide-react";
import { useEffect, useId, useMemo, useState, type KeyboardEvent } from "react";

import { COMMAND_SEARCH_DELAY_MS, type Command } from "../ui/command-bar";
import { FindDialog } from "./find-dialog";
import { findWithTypos } from "./find-ranking";
import { normal } from "./nav-catalog";
import styles from "./find.module.css";

const ORDER = [
  "Best match",
  "Actions",
  "Go to",
  "Leads",
  "Calls",
  "People",
  "Settings",
  "Ask Dipak",
  "Workspace",
  "Help",
];
const SCOPES: Record<string, string> = {
  ">": "Actions",
  "@": "People",
  "#": "Leads",
  "?": "Ask Dipak",
};

export type PaletteEntry = Command & { parent?: string; readOnly?: boolean };

export function fitPalette(groups: PaletteEntry[][], height: number) {
  // Allocate rows round-robin and charge the heading only when its group gets a row.
  let room = Math.max(0, height - Math.min(height * 0.12, 110) - 167);
  const take = groups.map(() => 0);
  for (let moved = true; moved; ) {
    moved = false;
    groups.forEach((entries, index) => {
      const cost = 34 + (take[index] === 0 ? 24 : 0);
      if (take[index] < entries.length && room >= cost) {
        take[index]++;
        room -= cost;
        moved = true;
      }
    });
  }
  return groups.flatMap((entries, index) => entries.slice(0, take[index]));
}

function rank(entries: readonly PaletteEntry[], text: string) {
  const decorated = entries.map((entry) => ({
    ...entry,
    href: entry.id,
    words: entry.keywords?.split("|").map((word) => word.trim()),
    blurb: entry.hint,
  }));
  return findWithTypos(decorated, text);
}

export function DesktopPalette({
  close,
  entries,
  recent,
  suggested,
  search,
}: {
  close: () => void;
  entries: readonly PaletteEntry[];
  recent: readonly PaletteEntry[];
  suggested: readonly PaletteEntry[];
  search: (query: string, signal: AbortSignal) => Promise<Command[]>;
}) {
  const [input, setInput] = useState("");
  const [at, setAt] = useState(0);
  const [height, setHeight] = useState(() => window.innerHeight);
  const [found, setFound] = useState<{ key: string; entries: Command[] }>();
  const list = useId();
  const trimmed = input.trim();
  const scope = SCOPES[trimmed[0]];
  const text = scope ? trimmed.slice(1).trim() : trimmed;
  const lookup =
    text.length >= 2 && (!scope || scope === "Leads" || scope === "People");
  const resultKey = `${scope ?? ""}:${text}`;

  useEffect(() => {
    const size = () => setHeight(window.innerHeight);
    window.addEventListener("resize", size);
    return () => window.removeEventListener("resize", size);
  }, []);

  useEffect(() => {
    if (!lookup) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void search(text, controller.signal).then(
        (entries) =>
          !controller.signal.aborted && setFound({ key: resultKey, entries }),
        () =>
          !controller.signal.aborted &&
          setFound({ key: resultKey, entries: [] }),
      );
    }, COMMAND_SEARCH_DELAY_MS);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [lookup, resultKey, search, text]);

  const hits = useMemo(() => {
    if (!trimmed)
      return fitPalette([recent.slice(0, 5), suggested.slice(0, 8)], height);
    const records = found?.key === resultKey ? found.entries : [];
    const matches = [...rank(entries, text), ...records].filter(
      (entry, index, all) =>
        (!scope || entry.group === scope) &&
        all.findIndex((item) => item.id === entry.id) === index,
    );
    const best =
      !scope && text
        ? matches.find((entry) => normal(entry.label) === normal(text))
        : undefined;
    return fitPalette(
      ORDER.map((group) =>
        group === "Best match"
          ? best
            ? [{ ...best, group }]
            : []
          : matches
              .filter((entry) => entry !== best && entry.group === group)
              .slice(0, 5),
      ),
      height,
    );
  }, [
    entries,
    found,
    height,
    recent,
    resultKey,
    scope,
    suggested,
    text,
    trimmed,
  ]);

  const current = Math.min(at, hits.length - 1);
  const run = (entry: PaletteEntry) => {
    close();
    entry.run();
  };
  const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (!hits.length || event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setAt(
        (current + (event.key === "ArrowDown" ? 1 : -1) + hits.length) %
          hits.length,
      );
    } else if (event.key === "Enter") {
      event.preventDefault();
      run(hits[current]);
    }
  };

  return (
    <FindDialog
      label="Search Sales X-Ray"
      close={close}
      className={styles.palette}
    >
      <div className={styles.field}>
        <Search size={18} aria-hidden="true" />
        <input
          data-find-focus=""
          value={input}
          onChange={(event) => {
            setInput(event.target.value);
            setAt(0);
          }}
          onKeyDown={onKey}
          placeholder="Search pages, leads, calls and people"
          aria-label="Search pages, leads, calls and people"
          autoComplete="off"
          role="combobox"
          aria-autocomplete="list"
          aria-controls={list}
          aria-expanded={hits.length > 0}
          aria-activedescendant={
            current >= 0 ? `${list}-${current}` : undefined
          }
        />
        <button type="button" onClick={close} aria-label="Close search">
          Esc
        </button>
      </div>
      <div
        id={list}
        className={styles.hits}
        role="listbox"
        aria-label="Search results"
      >
        {hits.map((entry, index) => (
          <div key={entry.id} role="presentation">
            {entry.group !== hits[index - 1]?.group ? (
              <p className={styles.groupLabel}>{entry.group}</p>
            ) : null}
            <div
              id={`${list}-${index}`}
              className={styles.hit}
              role="option"
              aria-selected={index === current}
              onPointerMove={() => setAt(index)}
              onClick={() => run(entry)}
            >
              <span aria-hidden="true">{entry.icon}</span>
              <span className={styles.hitText}>
                {entry.label}
                {entry.hint ? <small>{entry.hint}</small> : null}
              </span>
              {entry.readOnly ? <small>Read only</small> : null}
              {index === current ? (
                <CornerDownLeft size={14} aria-hidden="true" />
              ) : null}
            </div>
          </div>
        ))}
      </div>
      {hits.length === 0 ? (
        <p className={styles.empty} role="status">
          {lookup && found?.key !== resultKey
            ? "Searching…"
            : "Nothing matches."}
        </p>
      ) : null}
      <p className={styles.hints}>
        <span>
          <kbd>↑</kbd>
          <kbd>↓</kbd> Move
        </span>
        <span>
          <kbd>↵</kbd> Open
        </span>
        <span>
          <kbd>&gt;</kbd> Actions
        </span>
        <span>
          <kbd>@</kbd> People
        </span>
        <span>
          <kbd>#</kbd> Leads
        </span>
      </p>
    </FindDialog>
  );
}
