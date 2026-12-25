"use client";

/**
 * Writing one message for WhatsApp to approve: the words, the parts put in by
 * a button, and beside them the message as the person will read it. The kind
 * and the language are worked out while they write; what WhatsApp would refuse
 * is said here, and sending waits until it is cured. What was typed is kept on
 * this phone until it is sent, however the writer was closed.
 */
import { Building2, Clock, IndianRupee, Plus, UserRound } from "lucide-react";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";

import { createPortal } from "react-dom";

import { keepDraft, readDraft } from "../drafts";
import { LeadsError } from "../leads-client";
import type { WaNumber, WaStatus, WaTemplate } from "../whatsapp-client";
import { Picker } from "../../ui/picker";
import { Sheet } from "../../ui/sheet";
import { MessageBubble } from "./bubble";
import { changeTemplate, createTemplate } from "./client";
import {
  asRead,
  BODY_LIMIT,
  business,
  costWords,
  edited,
  fromTemplate,
  KIND_QUESTION,
  KIND_WORDS,
  kindOf,
  languageName,
  languageOf,
  LANGUAGES,
  NAME,
  pieces,
  problems,
  readable,
  toTemplate,
  withPart,
  WORDS,
  type Kind,
  type Part,
} from "./rules";
import {
  isStarterLanguage,
  started,
  type Starter,
  type StarterLanguage,
} from "./starters";
import styles from "./wa-templates.module.css";

/** What the writer opens with. */
export type Start =
  | { new: "own" }
  | { new: "ready"; starter: Starter }
  /** The same message in one more language. */
  | {
      new: "language";
      template: WaTemplate;
      taken: string[];
      starter?: Starter;
    }
  | { change: WaTemplate };

const STOP_EN = "Stop offers";
const STOP: Record<string, string> = {
  hi: "ऑफ़र बंद करें",
  mr: "ऑफर बंद करा",
};

type Written = {
  text: string;
  parts: Part[];
  kind: Kind;
  language: string;
};

function opened(start: Start, ours?: string | null): Written {
  const basic = [NAME, business(ours)];
  if ("change" in start) {
    const { change } = start;
    const before = fromTemplate(change, ours);
    return {
      text: before.text,
      parts: [
        ...before.parts,
        ...basic.filter(
          (part) => !before.parts.some((each) => each.means === part.means),
        ),
      ],
      // Refused for its kind: it goes back as what WhatsApp sees in it.
      kind:
        change.category === "MARKETING" ||
        /INCORRECT_CATEGORY|PROMOTIONAL/.test(change.rejectedReason ?? "")
          ? "MARKETING"
          : "UTILITY",
      language: change.language,
    };
  }
  if (start.new === "ready")
    return {
      ...started(start.starter, "en", ours),
      kind: start.starter.kind,
      language: "en",
    };
  if (start.new === "language") {
    const next =
      ["hi", "mr", "en", ...Object.keys(LANGUAGES)].find(
        (code) => !start.taken.includes(code),
      ) ?? "en";
    const kind =
      start.template.category === "MARKETING" ? "MARKETING" : "UTILITY";
    if (start.starter && isStarterLanguage(next))
      return { ...started(start.starter, next, ours), kind, language: next };
    const { parts } = fromTemplate(start.template, ours);
    return {
      text: "",
      parts: [
        ...parts,
        ...basic.filter(
          (part) => !parts.some((each) => each.means === part.means),
        ),
      ],
      kind,
      language: next,
    };
  }
  return { text: "", parts: basic, kind: "UTILITY", language: "en" };
}

type Own = { kind?: Kind; language?: string };

/** Where the unsent words of this message are kept: each has its own place. */
const draftKey = (start: Start, numberId: string): string =>
  `wa-message:${numberId}:${
    "change" in start
      ? `change:${start.change.name}:${start.change.language}`
      : start.new === "ready"
        ? `ready:${start.starter.key}`
        : start.new === "language"
          ? `language:${start.template.name}`
          : "own"
  }`;

/** What was typed here before and never sent. */
function kept(
  key: string,
  first: Written,
  taken: string[],
): { text: string; parts: Part[]; own: Own } | null {
  try {
    const was = JSON.parse(readDraft(key)) as {
      first?: unknown;
      text?: unknown;
      parts?: Part[];
      own?: Own;
    };
    // The message changed since, or that language is there now: start afresh.
    if (
      was.first !== first.text ||
      typeof was.text !== "string" ||
      !Array.isArray(was.parts) ||
      (was.own?.language && taken.includes(was.own.language))
    )
      return null;
    return { text: was.text, parts: was.parts, own: was.own ?? {} };
  } catch {
    return null;
  }
}

const titleOf = (start: Start): string =>
  "change" in start
    ? readable(start.change.name)
    : start.new === "ready"
      ? start.starter.title
      : start.new === "language"
        ? readable(start.template.name)
        : "Your own message";

export function WriterSheet({
  start,
  number,
  ours,
  onClose,
  onSent,
}: {
  /** null: closed. */
  start: Start | null;
  number: Pick<WaNumber, "id" | "displayNumber">;
  /** What a message calls the business. */
  ours?: string | null;
  onClose: () => void;
  onSent: (status: WaStatus) => void;
}) {
  // What it holds stays while the sheet slides away; each opening starts fresh.
  const [shown, setShown] = useState<{ start: Start; turn: number } | null>(
    start && { start, turn: 0 },
  );
  if (start && start !== shown?.start)
    setShown({ start, turn: (shown?.turn ?? 0) + 1 });
  // The sheet's foot, always in view: what stops it, and the button.
  const [foot, setFoot] = useState<HTMLDivElement | null>(null);
  return (
    <Sheet
      open={!!start}
      onClose={onClose}
      title={shown ? titleOf(shown.start) : "Message"}
      className={styles.sheet}
      data-sx-feature="whatsapp_message_writer"
      footer={<div ref={setFoot} className={styles.foot} />}
    >
      {shown ? (
        <Writer
          key={shown.turn}
          start={shown.start}
          number={number}
          ours={ours}
          foot={foot}
          onSent={onSent}
        />
      ) : null}
    </Sheet>
  );
}

export function Writer({
  start,
  number,
  ours,
  foot,
  onSent,
}: {
  start: Start;
  number: Pick<WaNumber, "id" | "displayNumber">;
  ours?: string | null;
  /** Where the button stands. */
  foot: HTMLElement | null;
  onSent: (status: WaStatus) => void;
}) {
  const taken = "new" in start && start.new === "language" ? start.taken : [];
  const place = draftKey(start, number.id);
  const [first] = useState(() => opened(start, ours));
  const [before] = useState(() => kept(place, first, taken));
  const [draft, setDraft] = useState<Written>(() =>
    before ? { ...first, text: before.text, parts: before.parts } : first,
  );
  const [own, setOwn] = useState<Own>(before?.own ?? {});
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [naming, setNaming] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const caret = useRef<number | null>(null);
  const { text, parts } = draft;

  const change = "change" in start ? start.change : null;
  const fresh = "new" in start && start.new === "own";
  // An approved message keeps its kind; Meta never changes it.
  const kindFixed = change?.status === "APPROVED";
  const reads = kindOf(asRead(text, parts));
  // One's own message: they say whether it was booked or bought. Only words
  // that offer something answer for them.
  const kind: Kind | null =
    own.kind ?? (fresh ? (reads === "MARKETING" ? reads : null) : draft.kind);
  const language =
    own.language ??
    (fresh && text.trim() ? languageOf(asRead(text, parts)) : draft.language);
  const made = toTemplate(text, parts);
  const [found] = problems(made.body, made.example);
  const extras = pieces(text, parts)
    .flatMap((piece) => (piece.part?.means === "other" ? [piece.part] : []))
    .filter((part, index, all) => all.indexOf(part) === index);
  // An approved message goes back only with other words.
  const same = kindFixed && text.trim() === first.text.trim();
  const ready = !found && !busy && !same && !!kind;

  useEffect(() => {
    keepDraft(
      place,
      draft.text === first.text && draft.parts === first.parts
        ? ""
        : JSON.stringify({
            first: first.text,
            text: draft.text,
            parts: draft.parts,
            own,
          }),
    );
  }, [place, first, draft.text, draft.parts, own]);

  // The caret stays where the person is after a part went in or out whole.
  useLayoutEffect(() => {
    if (caret.current === null || !box.current) return;
    box.current.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  }, [text]);

  const write = (next: { text: string; caret: number }, more?: Part) => {
    caret.current = next.caret;
    setSaid(null);
    setDraft((now) => ({
      ...now,
      text: next.text,
      parts: more ? [...now.parts, more] : now.parts,
    }));
  };
  const add = (part: Part) => {
    const known = parts.find((each) => each.label === part.label);
    const all = known ? parts : [...parts, part];
    const at = box.current?.selectionStart ?? text.length;
    write(withPart(text, at, known ?? part, all), known ? undefined : part);
    box.current?.focus();
  };
  const speak = (code: string) => {
    setOwn((now) => ({ ...now, language: code }));
    const starter =
      "new" in start && start.new !== "own" ? start.starter : null;
    // A ready message nobody has changed yet comes in the language picked.
    const untouched =
      starter &&
      (!text.trim() ||
        (["en", "hi", "mr"] as StarterLanguage[]).some(
          (each) => started(starter, each, ours).text === text,
        ));
    if (starter && untouched && isStarterLanguage(code))
      setDraft((now) => ({ ...now, ...started(starter, code, ours) }));
  };
  const submit = async () => {
    if (!kind) return;
    setBusy(true);
    setSaid(null);
    const sending = { text, parts, kind, language };
    try {
      const status = change
        ? await changeTemplate(number.id, change.name, sending)
        : await createTemplate(
            number.id,
            sending,
            "new" in start && start.new === "ready"
              ? start.starter.key
              : "new" in start && start.new === "language"
                ? start.template.name
                : undefined,
          );
      keepDraft(place, "");
      onSent(status);
    } catch (reason) {
      setSaid(
        reason instanceof LeadsError
          ? reason.message
          : "Check your connection and try again. Your words are still here.",
      );
      setBusy(false);
    }
  };

  return (
    <form
      className={styles.writer}
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) void submit();
      }}
    >
      <div className={styles.side}>
        {change?.why ? (
          <p className={styles.why} role="note">
            {change.why}
          </p>
        ) : null}
        <div className={styles.card}>
          <Words
            box={box}
            text={text}
            parts={parts}
            autoFocus={fresh}
            onWrite={(after) => write(edited(text, after, parts))}
          />
          <div className={styles.add} role="group" aria-label="Put in">
            {[
              { part: NAME, icon: UserRound },
              { part: business(ours), icon: Building2 },
              {
                part: {
                  means: "other",
                  label: "Day and time",
                  example: "Monday, 5 pm",
                } as Part,
                icon: Clock,
              },
              {
                part: {
                  means: "other",
                  label: "Amount",
                  example: "₹5,000",
                } as Part,
                icon: IndianRupee,
              },
            ].map(({ part, icon: Icon }) => (
              <button
                key={part.label}
                type="button"
                data-sx-feature="whatsapp_message_add_part"
                onClick={() => add(part)}
              >
                <Icon size={16} aria-hidden="true" />
                {part.label}
              </button>
            ))}
            <button
              type="button"
              aria-expanded={naming}
              data-sx-feature="whatsapp_message_add_other"
              onClick={() => setNaming((now) => !now)}
            >
              <Plus size={16} aria-hidden="true" />
              Something else
            </button>
          </div>
          {naming ? (
            <OtherPart
              taken={parts}
              onAdd={(part) => {
                setNaming(false);
                add(part);
              }}
            />
          ) : null}
        </div>
        {extras.length ? (
          <div className={styles.examples}>
            {extras.map((part) => (
              <label key={part.label} className={styles.field}>
                <span>{part.label}, for example</span>
                <input
                  data-sx-feature="whatsapp_message_example"
                  value={part.example}
                  maxLength={100}
                  onChange={(event) => {
                    const example = event.target.value;
                    setSaid(null);
                    setDraft((now) => ({
                      ...now,
                      parts: now.parts.map((each) =>
                        each.label === part.label ? { ...each, example } : each,
                      ),
                    }));
                  }}
                />
              </label>
            ))}
          </div>
        ) : null}
      </div>
      <div className={styles.side}>
        <MessageBubble
          text={asRead(text.trim(), parts)}
          empty="Your message shows here."
          footer={change?.footer}
          buttons={
            kind === "MARKETING"
              ? change?.buttons?.length
                ? change.buttons
                : [STOP[language] ?? STOP_EN]
              : (change?.buttons ?? []).filter(
                  (each) => ![STOP_EN, ...Object.values(STOP)].includes(each),
                )
          }
        />
        {kindFixed ? null : (
          <div className={styles.field}>
            <span id="wa-kind">{KIND_QUESTION}</span>
            <div
              className={styles.kinds}
              role="radiogroup"
              aria-labelledby="wa-kind"
            >
              {(
                [
                  ["UTILITY", "Yes"],
                  ["MARKETING", "No"],
                ] as const
              ).map(([key, words]) => (
                <button
                  key={key}
                  type="button"
                  role="radio"
                  aria-checked={kind === key}
                  data-sx-feature="whatsapp_message_kind"
                  onClick={() => {
                    setSaid(null);
                    setOwn((now) => ({ ...now, kind: key }));
                  }}
                >
                  {words}
                  <small>{KIND_WORDS[key]}</small>
                  <small>
                    {costWords(key, number.displayNumber).replace(" each", "")}
                  </small>
                </button>
              ))}
            </div>
          </div>
        )}
        {!kindFixed && kind === "UTILITY" && reads === "MARKETING" ? (
          <p className={styles.note}>
            This reads like an offer. WhatsApp may refuse it or count it as one.
          </p>
        ) : null}
        {change ? null : (
          <div className={styles.field}>
            <span id="wa-language">Language</span>
            <Picker
              data-sx-feature="whatsapp_message_language"
              title="Language"
              ariaLabel="Language"
              value={language}
              options={Object.keys(LANGUAGES)
                .filter((code) => !taken.includes(code))
                .map((code) => ({ key: code, label: languageName(code) }))}
              onChange={(code) => code && speak(code)}
            />
          </div>
        )}
      </div>
      {foot
        ? createPortal(
            <div className={styles.send}>
              {said || (found && text.trim()) ? (
                <p className={styles.problem} role="alert">
                  {said ?? WORDS[found]}
                </p>
              ) : (
                <p className={styles.note}>
                  {!kind && text.trim()
                    ? "Say above whether they have booked or bought it."
                    : change?.status === "APPROVED"
                      ? "WhatsApp checks the new words. Until then this message can’t be sent."
                      : "WhatsApp checks it, usually in minutes. We tell you when it’s ready."}
                </p>
              )}
              <button
                type="button"
                className={styles.primary}
                disabled={!ready}
                data-sx-feature="whatsapp_message_send_for_approval"
                onClick={() => void submit()}
              >
                {busy
                  ? "Sending…"
                  : change
                    ? "Send again"
                    : "Send for approval"}
              </button>
            </div>,
            foot,
          )
        : null}
    </form>
  );
}

/** The box: named parts shine through from a copy of the words under it. */
function Words({
  box,
  text,
  parts,
  autoFocus,
  onWrite,
}: {
  box: RefObject<HTMLTextAreaElement | null>;
  text: string;
  parts: Part[];
  autoFocus: boolean;
  onWrite: (after: string) => void;
}) {
  const id = useId();
  useEffect(() => {
    if (autoFocus && window.matchMedia?.("(min-width: 900px)").matches)
      box.current?.focus();
  }, [autoFocus, box]);
  return (
    <div className={styles.box}>
      <div className={styles.under} aria-hidden="true">
        {pieces(text, parts).map((piece) =>
          piece.part ? (
            <mark key={piece.at}>{piece.text}</mark>
          ) : (
            <span key={piece.at}>{piece.text}</span>
          ),
        )}
        {/* A last empty line is as high as a written one. */}
        {"\u200b"}
      </div>
      <label htmlFor={id} className={styles.hidden}>
        The message
      </label>
      <textarea
        id={id}
        ref={box}
        data-plain=""
        data-sx-feature="whatsapp_message_words"
        value={text}
        maxLength={BODY_LIMIT + 200}
        rows={4}
        placeholder="Hi, …"
        onChange={(event) => onWrite(event.target.value)}
      />
    </div>
  );
}

/** A part of one's own: what it is, and what stands there for example. */
function OtherPart({
  taken,
  onAdd,
}: {
  taken: Part[];
  onAdd: (part: Part) => void;
}) {
  const [label, setLabel] = useState("");
  const [example, setExample] = useState("");
  const name = label.replace(/[[\]\n]/g, "").trim();
  const ready =
    !!name && !!example.trim() && !taken.some((part) => part.label === name);
  const add = () =>
    ready && onAdd({ means: "other", label: name, example: example.trim() });
  const onEnter = (event: React.KeyboardEvent) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    add();
  };
  return (
    <div className={styles.other}>
      <label className={styles.field}>
        <span>What goes there</span>
        <input
          data-sx-feature="whatsapp_message_other_label"
          value={label}
          maxLength={40}
          placeholder="Order number"
          onKeyDown={onEnter}
          onChange={(event) => setLabel(event.target.value)}
        />
      </label>
      <label className={styles.field}>
        <span>For example</span>
        <input
          data-sx-feature="whatsapp_message_other_example"
          value={example}
          maxLength={100}
          placeholder="A-1024"
          onKeyDown={onEnter}
          onChange={(event) => setExample(event.target.value)}
        />
      </label>
      <button
        type="button"
        className={styles.secondary}
        disabled={!ready}
        data-sx-feature="whatsapp_message_other_add"
        onClick={add}
      >
        Put it in
      </button>
    </div>
  );
}
