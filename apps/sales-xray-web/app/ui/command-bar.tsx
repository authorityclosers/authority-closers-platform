"use client";

/**
 * The command bar (slice 9 of the new map, owner, 22 Oct 2026: "Approved:
 * the new map"): one search for places, actions, leads and calls. Ctrl K or
 * ⌘K on a computer, the search button in a phone's top bar.
 *
 * It sits on the kit Sheet, so Back, Escape, a tap outside and a swipe down
 * close it: a glass sheet on phones, a centred glass panel on computers.
 * Arrow keys move through the results, Enter opens one. With no words typed
 * it lists the places and actions; typing filters them and, from two
 * letters, asks for matching leads (the page that opens the bar supplies the
 * search, so this file knows nothing about leads).
 */

import { ChevronRight, CornerDownLeft, Search, SearchX, X } from "lucide-react";
import {
  Fragment,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import { trackControlChange } from "../telemetry-controls";
import { controlChoiceValue } from "./kit";
import { Sheet } from "./sheet";
import styles from "./command-bar.module.css";

export type Command = {
  id: string;
  group: string;
  label: string;
  /** One line under the label: a stage, a section's purpose. */
  hint?: string;
  /** Other words that should find it ("dashboard" finds Home). */
  keywords?: string;
  icon: ReactNode;
  /** An action tile's colour, from the Home palette. */
  tone?: "emerald" | "violet" | "orange" | "sky" | "rose";
  run: () => void;
  /** A small button at the row's end for its quick action, Call beside a lead
   *  (phone QA, 1 Nov 2026, ph2-27: a full-width Call row was a fat-finger dial). */
  aside?: { label: string; icon: ReactNode; run: () => void };
  /** "Show all leads", "No leads called …": a line about the results, not one
   *  of them, so its group shows no count. */
  about?: boolean;
  /** Left out while nothing is typed: the menu beside the sheet holds it. */
  typedOnly?: boolean;
};

/**
 * Each typed word must start a word of the label, hint or keywords, in any
 * case ("as" finds "Asha", never "sales"); the label's own first word first.
 */
/** Small words a search never matches on ("an" finds Analyse, not "and"). */
const FILLER = new Set([
  "a",
  "and",
  "or",
  "the",
  "for",
  "of",
  "to",
  "your",
  "with",
  "is",
  "its",
]);

export function matchCommands(
  commands: readonly Command[],
  text: string,
): Command[] {
  const typed = text.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (!typed.length) return [...commands];
  // Filler words leave the typed text too ("help and support" finds Help &
  // support), unless that is all there is (bug review, 12 Dec 2026).
  const meant = typed.filter((word) => !FILLER.has(word));
  const words = meant.length ? meant : typed;
  const keepFiller = !meant.length;
  const scored = commands.flatMap((command) => {
    const known =
      `${command.label} ${command.hint ?? ""} ${command.keywords ?? ""}`
        .toLocaleLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter((each) => each && (keepFiller || !FILLER.has(each)));
    if (!words.every((word) => known.some((each) => each.startsWith(word))))
      return [];
    const label = command.label.toLocaleLowerCase();
    const score = label.startsWith(words[0])
      ? 0
      : label.includes(` ${words[0]}`)
        ? 1
        : 2;
    return [{ command, score }];
  });
  return scored.sort((a, b) => a.score - b.score).map(({ command }) => command);
}

export const COMMAND_SEARCH_DELAY_MS = 200;

const NOTHING_FOUND = { words: "", results: [] as Command[] };

/** What was open last: shown while nothing is typed; typed words find the
 *  leads and calls themselves. */
const RECENT = "Recent";

/** With nothing typed, these groups show, in this order: what was open a
 *  moment ago as rows, then the actions and the places as tiles. */
const RESTING = [RECENT, "Actions", "Go to"];

/** While typing, people first: leads, then calls, then places and actions. */
const TYPED = ["Leads", "Calls", "Go to", "Actions"];

/** The typed words' matches in a label, in bold: each word where it starts a
 *  word, as matchCommands finds them. */
function Marked({ text, words }: { text: string; words: string }) {
  const typed = words.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (!typed.length) return <>{text}</>;
  const parts: ReactNode[] = [];
  let at = 0;
  const lower = text.toLocaleLowerCase();
  while (at < text.length) {
    const start = at === 0 || !/[\p{L}\p{N}]/u.test(text[at - 1]);
    const hit = start
      ? typed
          .filter((word) => lower.startsWith(word, at))
          .sort((a, b) => b.length - a.length)[0]
      : undefined;
    if (hit) {
      parts.push(<mark key={at}>{text.slice(at, at + hit.length)}</mark>);
      at += hit.length;
    } else {
      const next = parts.length && typeof parts.at(-1) === "string";
      if (next) parts[parts.length - 1] = `${parts.at(-1)}${text[at]}`;
      else parts.push(text[at]);
      at += 1;
    }
  }
  return <>{parts}</>;
}

/** The tile a row below or above this one, the nearest across; -1 at the ends
 *  and where nothing is laid out side by side. */
export function tileBeside(
  tiles: readonly (Element | null)[],
  from: number,
  down: boolean,
): number {
  const here = tiles[from]?.getBoundingClientRect();
  if (!here?.height) return -1;
  let best = -1;
  let least = Infinity;
  tiles.forEach((tile, at) => {
    if (!tile || at === from) return;
    const box = tile.getBoundingClientRect();
    const away = down ? box.top - here.bottom : here.top - box.bottom;
    if (away < 0) return;
    const across = Math.abs(
      box.left + box.width / 2 - here.left - here.width / 2,
    );
    // The nearest row first, then the tile straight below or above.
    const far = Math.round(away) * 10_000 + across;
    if (far < least) {
      least = far;
      best = at;
    }
  });
  return best;
}

export function CommandBar({
  open,
  onClose,
  commands,
  search,
  placeholder = "Search leads, calls and places",
}: {
  open: boolean;
  onClose: () => void;
  /** Places and actions this person can use, in the order to show them. */
  commands: readonly Command[];
  /**
   * Results for the words typed (leads; a "search calls for …" step), read
   * after a short pause; a failed read shows nothing.
   */
  search?: (text: string, signal: AbortSignal) => Promise<Command[]>;
  placeholder?: string;
}) {
  const [text, setText] = useState("");
  // What the page's search found, and for which words: older answers never
  // show under newer words.
  const [found, setFound] = useState<{ words: string; results: Command[] }>(
    NOTHING_FOUND,
  );
  const [active, setActive] = useState(0);
  // The command the person moved to, by id: leads and calls that arrive a
  // moment later sort above it, and Enter must still run this one (bug
  // review, 12 Dec 2026).
  const [pickedId, setPickedId] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();

  // Each opening starts empty, with the cursor in the box.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setText("");
      setFound(NOTHING_FOUND);
      setActive(0);
      setPickedId(null);
    }
  }
  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() =>
      inputRef.current?.focus({ preventScroll: true }),
    );
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  const words = text.trim();
  useEffect(() => {
    if (!open || !search || words.length < 2) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      search(words, controller.signal).then(
        (results) => {
          if (!controller.signal.aborted) setFound({ words, results });
        },
        () => {
          if (!controller.signal.aborted) setFound({ words, results: [] });
        },
      );
    }, COMMAND_SEARCH_DELAY_MS);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [open, search, words]);

  const searching =
    Boolean(search) && words.length >= 2 && found.words !== words;
  const results = useMemo(() => {
    const listed = [
      ...(words
        ? matchCommands(
            commands.filter((command) => command.group !== RECENT),
            words,
          )
        : commands.filter((command) => !command.typedOnly)),
      ...(words.length >= 2 && found.words === words ? found.results : []),
    ];
    // At rest: the actions first, as tiles, then the places as a grid
    // (owner, live bench, 11 Dec 2026: a long list of places said nothing).
    const order = words ? TYPED : RESTING;
    const rank = (group: string) => order.indexOf(group) + 1 || 99;
    return listed
      .map((command, at) => ({ command, at }))
      .sort(
        (a, b) => rank(a.command.group) - rank(b.command.group) || a.at - b.at,
      )
      .map(({ command }) => command);
  }, [commands, found, words]);
  const pickedAt = pickedId
    ? results.findIndex((command) => command.id === pickedId)
    : -1;
  const shown =
    pickedAt >= 0
      ? pickedAt
      : Math.min(active, Math.max(results.length - 1, 0));
  const pick = (at: number) => {
    setActive(at);
    setPickedId(results[at]?.id ?? null);
  };

  const run = (command: Pick<Command, "run">, group?: string) => {
    if (group) {
      trackControlChange(
        "shell_command_result_open",
        "change",
        controlChoiceValue(
          {
            Actions: "actions",
            "Go to": "navigation",
            Recent: "navigation",
            Leads: "leads",
            Calls: "calls",
            Reports: "reports",
            Settings: "settings",
          },
          group,
        ),
      );
    }
    onClose();
    command.run();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (!results.length) return;
    const step =
      event.key === "ArrowDown" || event.key === "ArrowRight"
        ? 1
        : event.key === "ArrowUp" || event.key === "ArrowLeft"
          ? -1
          : 0;
    const across = event.key === "ArrowLeft" || event.key === "ArrowRight";
    // With words typed, left and right move the cursor in them.
    if (step && !(across && text)) {
      event.preventDefault();
      const tiles = results.map((_, at) =>
        document.getElementById(optionId(at)),
      );
      const beside =
        across || words ? -1 : tileBeside(tiles, shown, step === 1);
      const next =
        beside >= 0 ? beside : (shown + step + results.length) % results.length;
      pick(next);
      tiles[next]?.scrollIntoView?.({ block: "nearest" });
    } else if (event.key === "Enter") {
      event.preventDefault();
      run(results[shown], results[shown].group);
    }
  };

  const groups: { name: string; items: { command: Command; at: number }[] }[] =
    [];
  results.forEach((command, at) => {
    const group = groups.find((item) => item.name === command.group);
    if (group) group.items.push({ command, at });
    else groups.push({ name: command.group, items: [{ command, at }] });
  });
  const optionId = (at: number) => `${listId}-${at}`;

  return (
    <Sheet
      data-sx-feature="shell_command_sheet"
      open={open}
      onClose={onClose}
      title="Search"
      hideTitle
      closeButton={false}
      wide="center"
    >
      <div className={styles.field} data-sheet-no-drag="">
        <Search size={18} className={styles.fieldIcon} aria-hidden="true" />
        <input
          data-sx-feature="shell_command_search"
          data-sx-search=""
          data-sx-results={searching ? undefined : results.length}
          ref={inputRef}
          type="search"
          className={styles.input}
          value={text}
          placeholder={placeholder}
          aria-label="Search"
          role="combobox"
          aria-expanded={results.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={results.length ? optionId(shown) : undefined}
          enterKeyHint="go"
          autoComplete="off"
          onChange={(event) => {
            setText(event.target.value);
            setActive(0);
            setPickedId(null);
          }}
          onKeyDown={onKeyDown}
        />
        {text ? (
          <button
            data-sx-feature="shell_command_search_clear"
            data-sx-clears="shell_command_search"
            type="button"
            className={styles.clear}
            aria-label="Clear the search"
            onClick={() => {
              setText("");
              setActive(0);
              setPickedId(null);
              inputRef.current?.focus();
            }}
          >
            <X size={14} strokeWidth={2.6} aria-hidden="true" />
          </button>
        ) : (
          <kbd className={styles.esc} aria-hidden="true">
            Esc
          </kbd>
        )}
      </div>
      <div
        id={listId}
        role="listbox"
        aria-label="Results"
        className={styles.results}
        data-sheet-no-drag=""
      >
        {searching ? (
          <div className={styles.searching} role="status">
            <span className={styles.hidden}>Looking for leads and calls…</span>
            {[0, 1, 2].map((row) => (
              <span key={row} className={styles.skeleton} aria-hidden="true">
                <i />
                <span>
                  <b />
                  <small />
                </span>
              </span>
            ))}
          </div>
        ) : null}
        {groups.map((group) => {
          const look = words
            ? "rows"
            : group.name === "Go to"
              ? "grid"
              : group.name === "Actions"
                ? "actions"
                : "rows";
          return (
            <div
              key={group.name}
              role="group"
              aria-label={group.name}
              className={styles.groupBox}
            >
              <div className={styles.group} aria-hidden="true">
                <span>
                  {group.name === "Actions" && !words
                    ? "Quick actions"
                    : group.name}
                </span>
                {words && !group.items.some(({ command }) => command.about) ? (
                  <b>{group.items.length}</b>
                ) : null}
              </div>
              <div className={styles.items} data-look={look}>
                {group.items.map(({ command, at }) => {
                  const option = (
                    <div
                      data-sx-feature="shell_command_result_open"
                      data-sx-kind="managed"
                      id={optionId(at)}
                      role="option"
                      aria-selected={at === shown}
                      className={styles.option}
                      data-look={look}
                      data-tone={command.tone}
                      style={{ "--rise": Math.min(at, 12) } as CSSProperties}
                      onPointerMove={() => {
                        if (at !== shown) pick(at);
                      }}
                      onClick={() => run(command, command.group)}
                    >
                      <span className={styles.icon} aria-hidden="true">
                        {command.icon}
                      </span>
                      <span className={styles.words}>
                        <span className={styles.label}>
                          <Marked text={command.label} words={words} />
                        </span>
                        {command.hint && look !== "grid" ? (
                          <span className={styles.hint}>{command.hint}</span>
                        ) : null}
                      </span>
                      {look !== "rows" ? null : at === shown ? (
                        <CornerDownLeft
                          size={15}
                          className={styles.enter}
                          aria-hidden="true"
                        />
                      ) : (
                        <ChevronRight
                          size={16}
                          className={styles.go}
                          aria-hidden="true"
                        />
                      )}
                    </div>
                  );
                  return command.aside ? (
                    <div key={command.id} className={styles.withAside}>
                      {option}
                      <button
                        data-sx-feature="shell_command_result_quick_action"
                        type="button"
                        className={styles.aside}
                        aria-label={command.aside.label}
                        onClick={() => command.aside && run(command.aside)}
                      >
                        {command.aside.icon}
                      </button>
                    </div>
                  ) : (
                    <Fragment key={command.id}>{option}</Fragment>
                  );
                })}
              </div>
            </div>
          );
        })}
        {words && !results.length && !searching ? (
          <div className={styles.none}>
            <span className={styles.noneArt} aria-hidden="true">
              <SearchX size={24} strokeWidth={2} />
            </span>
            <b>Nothing matches “{words}”.</b>
            <small>
              Try a lead&rsquo;s name, 4 digits of a number, or a page.
            </small>
          </div>
        ) : null}
      </div>
    </Sheet>
  );
}
