"use client";

/**
 * After the company's name: what we find about it, then Founders Brain at once
 * from that. One page each, in the look of company-flow.tsx, which goes on with
 * the first leads. The server holds every step, so leaving is never a loss.
 */

import {
  AlertCircle,
  ArrowRight,
  AtSign,
  Building2,
  Check,
  ChevronLeft,
  Clock,
  Globe,
  Link2,
  LoaderCircle,
  MapPin,
  MessageSquareText,
  Mic,
  Phone,
  Plus,
  ShoppingBag,
  Square,
  type LucideIcon,
} from "lucide-react";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";

import { BrainGlass } from "../../ask-dipak/brain-glass";
import { keptVoice } from "../../ask-dipak/brain-voice";
import {
  MAX_ANSWER,
  saveAnswer,
  skipQuestion,
} from "../../ask-dipak/founders-brain-client";
import { useDictation } from "../../ask-dipak/use-dictation";
import { DoorBrand } from "../../door/door";
import { haptic } from "../../ui/haptics";
import { oneGreen } from "../../ui/one/one";
import type { Sender } from "../company/company-client";
import shell from "../company/company-flow.module.css";
import { worldOf } from "../company/grounds";
import { ModelWorld } from "../model/model-world";
import {
  changeFact,
  findMore,
  findWebsite,
  goStep,
  keepFacts,
  readStart,
  sayOurs,
  websiteIn,
  type Fact,
  type FactId,
  type Start,
} from "./start-client";
import styles from "./start-flow.module.css";
import { TestMark } from "./test-mark";

const LOOK: Readonly<
  Record<FactId, { label: string; add: string; icon: LucideIcon; max: number }>
> = {
  name: { label: "Name", add: "Name", icon: Building2, max: 80 },
  about: {
    label: "What you do",
    add: "What do you do?",
    icon: MessageSquareText,
    max: 500,
  },
  offers: {
    label: "You sell",
    add: "What do you sell?",
    icon: ShoppingBag,
    max: 500,
  },
  address: { label: "Address", add: "Address", icon: MapPin, max: 300 },
  phone: { label: "Phone", add: "Phone", icon: Phone, max: 40 },
  email: { label: "Email", add: "Email", icon: AtSign, max: 120 },
  hours: { label: "Open", add: "Opening hours", icon: Clock, max: 80 },
  links: { label: "Also at", add: "Your pages", icon: Link2, max: 300 },
};
/** What a company without a page of its own is asked for. */
const WANTED: readonly FactId[] = ["about", "address", "phone"];

/** The part of the brain a fact or an answer lights: the guide's seven days. */
const PART: Readonly<Record<string, number>> = {
  about: 0,
  address: 0,
  hours: 3,
  phone: 3,
  offers: 2,
  q023: 1,
  q047: 2,
  q004: 0,
  q009: 0,
  q002: 0,
};

const reason = (error: unknown) =>
  error instanceof Error && error.message
    ? error.message
    : "Try again in a moment.";

export type StartFlowProps = Readonly<{
  start: Start;
  onStart: (next: Start) => void;
  screen: "found" | "brain";
  onScreen: (screen: "found" | "brain" | "leads") => void;
  name: string;
  /** What was typed on the page before, when it was an address. */
  address: string | null;
  test: boolean;
  sender: Sender | null;
  onLeave: () => void;
}>;

export function StartFlow(props: StartFlowProps) {
  const { start, screen, onLeave } = props;
  const titleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [fault, setFault] = useState("");
  const [busy, setBusy] = useState(false);
  const [answered, setAnswered] = useState<{ part: number; at: number } | null>(
    null,
  );
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    window.scrollTo?.(0, 0);
  }, [screen]);

  const company =
    start.facts.find((fact) => fact.id === "name")?.value ?? props.name;
  const known = start.facts.some((fact) => fact.id !== "name");
  const lit = Array.from({ length: 7 }, () => 0);
  if (screen === "brain") {
    for (const fact of start.facts)
      if (fact.kept && fact.id in PART) lit[PART[fact.id]] += 0.3;
    const open = new Set(start.questions.map((question) => question.id));
    if (start.brain_on)
      for (const id of ["q023", "q047", "q004"])
        if (!open.has(id)) lit[PART[id]] += 0.4;
  }

  const head = { titleId, heading };
  return (
    <main
      {...oneGreen(shell.page)}
      data-screen={screen}
      aria-labelledby={titleId}
      aria-busy={busy}
    >
      <div className={`${shell.table} ${styles.table}`} data-screen={screen}>
        <span className={shell.haze} data-full="" aria-hidden="true" />
        <div className={shell.room}>
          {screen === "brain" ? (
            <div className={styles.brain}>
              <BrainGlass
                lit={lit.map((share) => Math.min(1, share))}
                grown={answered?.part}
                working={busy}
              />
            </div>
          ) : (
            <ModelWorld
              className={shell.model}
              world={known ? worldOf(null) : null}
              stage={known ? "chosen" : "nothing"}
              name={company}
              price=""
            />
          )}
        </div>
        <div className={shell.bar}>
          {screen === "brain" ? (
            <button
              data-sx-feature="welcome_start_back"
              type="button"
              className={shell.back}
              aria-label="Back"
              disabled={busy}
              onClick={() => props.onScreen("found")}
            >
              <ChevronLeft size={26} aria-hidden="true" />
            </button>
          ) : (
            <DoorBrand markOnly />
          )}
          <span className={shell.count}>
            {screen === "brain" ? "3 of 4" : "2 of 4"}
            {props.test ? <TestMark after /> : null}
          </span>
          <button
            data-sx-feature="welcome_start_later"
            type="button"
            className={shell.later}
            onClick={onLeave}
          >
            Later
          </button>
        </div>
      </div>
      <div className={shell.words} key={screen}>
        <div className={shell.refusal} role="alert">
          {fault ? (
            <p>
              <AlertCircle size={18} strokeWidth={2.4} aria-hidden="true" />
              <span>{fault}</span>
            </p>
          ) : null}
        </div>
        {screen === "found" ? (
          <Found {...props} {...head} {...{ busy, setBusy, setFault }} />
        ) : (
          <Asking
            {...props}
            {...head}
            {...{ busy, setBusy, setFault }}
            onAnswered={(id) =>
              setAnswered((last) => ({
                part: PART[id] ?? 0,
                at: (last?.at ?? 0) + 1,
              }))
            }
          />
        )}
      </div>
    </main>
  );
}

/** The same page while its step is read: the plot, and rows as they will stand. */
export function StartWaiting() {
  return (
    <main {...oneGreen(shell.page)} aria-busy="true">
      <div className={`${shell.table} ${styles.table}`}>
        <span className={shell.haze} data-full="" aria-hidden="true" />
        <div className={shell.room}>
          <ModelWorld
            className={shell.model}
            world={null}
            stage="nothing"
            name=""
            price=""
          />
        </div>
        <div className={shell.bar}>
          <DoorBrand markOnly />
        </div>
      </div>
      <div className={shell.words} role="status">
        <h1 className={shell.heard}>Loading</h1>
        <span className={shell.ghostTitle} aria-hidden="true" />
        <div className={styles.facts} aria-hidden="true">
          {[0, 1, 2, 3].map((at) => (
            <span key={at} className={styles.ghost} data-at={at} />
          ))}
        </div>
      </div>
    </main>
  );
}

type Inside = StartFlowProps &
  Readonly<{
    titleId: string;
    heading: React.RefObject<HTMLHeadingElement | null>;
    busy: boolean;
    setBusy: (busy: boolean) => void;
    setFault: (fault: string) => void;
  }>;

/* ---------- What we found ---------- */

function Found({
  start,
  onStart,
  onScreen,
  name,
  address,
  sender,
  titleId,
  heading,
  busy,
  setBusy,
  setFault,
}: Inside) {
  const [looking, setLooking] = useState(start.reached === null);
  const [typing, setTyping] = useState<FactId | "website" | null>(null);
  const [saving, setSaving] = useState<FactId | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  async function look(where: string | null) {
    setFault("");
    setLooking(true);
    setTyping(null);
    try {
      let next = await findWebsite(where, sender);
      if (!alive.current) return;
      onStart(next);
      if (next.more) {
        next = await findMore(sender);
        if (!alive.current) return;
        onStart(next);
      }
    } catch (error) {
      if (!alive.current) return;
      setFault(reason(error));
      // Nothing is lost: the same page takes the answers typed.
      onStart({ ...start, reached: start.reached ?? false });
    }
    if (alive.current) setLooking(false);
  }
  const begun = useRef(false);
  useEffect(() => {
    if (begun.current || start.reached !== null) return;
    begun.current = true;
    // The first look goes out by itself, once.
    void look(address);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function change(
    id: FactId,
    body: Readonly<{ value?: string; kept?: boolean }>,
  ) {
    if (saving) return;
    setFault("");
    setSaving(id);
    // A tick answers at once; the server's no takes it back.
    if (body.kept !== undefined)
      onStart({
        ...start,
        facts: start.facts.map((fact) =>
          fact.id === id ? { ...fact, kept: body.kept! } : fact,
        ),
      });
    try {
      onStart(await changeFact(id, body, sender));
      haptic("tap");
      setTyping(null);
    } catch (error) {
      if (body.kept !== undefined) onStart(start);
      setFault(reason(error));
    }
    setSaving(null);
  }

  async function ours(yes: boolean) {
    if (busy) return;
    setFault("");
    setBusy(true);
    try {
      onStart(await sayOurs(yes, sender));
    } catch (error) {
      setFault(reason(error));
    }
    setBusy(false);
  }

  async function keep() {
    if (busy) return;
    setFault("");
    setBusy(true);
    try {
      onStart(await keepFacts(sender));
      haptic("success");
      onScreen("brain");
    } catch (error) {
      setFault(reason(error));
    }
    setBusy(false);
  }

  const facts = start.facts;
  const kept = facts.filter((fact) => fact.kept).length;
  const missing = looking
    ? []
    : WANTED.filter((id) => !facts.some((fact) => fact.id === id));
  const told = facts.length > 0;
  const title = looking
    ? told
      ? "Reading your website"
      : "Looking you up"
    : start.guessed
      ? "Is this you?"
      : told && start.reached
        ? "What we found"
        : `Tell us about ${name || "your company"}`;
  return (
    <>
      <h1
        id={titleId}
        ref={heading}
        tabIndex={-1}
        className={`${shell.title} ${styles.title}`}
        role={looking ? "status" : undefined}
      >
        {title}
      </h1>
      {typing === "website" ? (
        <Typing
          label="Website"
          value={start.host ?? ""}
          max={200}
          mode="url"
          saving={false}
          onSave={(value) => {
            if (!websiteIn(value))
              return setFault("Type the address, like yourbusiness.com.");
            void look(value);
          }}
          onClose={() => setTyping(null)}
        />
      ) : (
        <button
          data-sx-feature="welcome_start_website"
          type="button"
          className={styles.site}
          disabled={looking || busy}
          onClick={() => setTyping("website")}
        >
          <Globe size={18} strokeWidth={2.2} aria-hidden="true" />
          <span>
            {start.host
              ? start.reached === false && !looking
                ? `${start.host} didn’t open`
                : start.host
              : looking && address
                ? address.replace(/^https?:\/\//i, "")
                : "Add your website"}
          </span>
          {looking ? (
            <LoaderCircle
              className={shell.turning}
              size={18}
              aria-hidden="true"
            />
          ) : null}
        </button>
      )}
      <ul className={styles.facts}>
        {facts.map((fact, index) => (
          <li
            key={fact.id}
            style={{ "--at": Math.min(index, 7) } as React.CSSProperties}
          >
            {typing === fact.id ? (
              <Typing
                label={LOOK[fact.id].label}
                value={fact.value}
                max={LOOK[fact.id].max}
                mode={modeOf(fact.id)}
                saving={saving === fact.id}
                onSave={(value) => void change(fact.id, { value, kept: true })}
                onClose={() => setTyping(null)}
              />
            ) : (
              <FactRow
                fact={fact}
                sure={!start.guessed}
                busy={busy || saving !== null}
                onType={() => setTyping(fact.id)}
                onKeep={(keep) => void change(fact.id, { kept: keep })}
              />
            )}
          </li>
        ))}
        {looking
          ? Array.from({ length: Math.max(1, 4 - facts.length) }, (_, at) => (
              <li key={`ghost-${at}`} aria-hidden="true">
                <span className={styles.ghost} data-at={at} />
              </li>
            ))
          : null}
        {start.guessed
          ? null
          : missing.map((id) => {
              const { icon: Icon, add } = LOOK[id];
              return (
                <li key={id}>
                  {typing === id ? (
                    <Typing
                      label={LOOK[id].label}
                      value=""
                      max={LOOK[id].max}
                      mode={modeOf(id)}
                      saving={saving === id}
                      onSave={(value) => void change(id, { value })}
                      onClose={() => setTyping(null)}
                    />
                  ) : (
                    <button
                      data-sx-feature="welcome_start_fact_add"
                      type="button"
                      className={styles.add}
                      disabled={busy}
                      onClick={() => setTyping(id)}
                    >
                      <span className={styles.icon} aria-hidden="true">
                        <Icon size={20} strokeWidth={2.1} />
                      </span>
                      <span>{add}</span>
                      <Plus size={22} aria-hidden="true" />
                    </button>
                  )}
                </li>
              );
            })}
      </ul>
      <div className={shell.foot}>
        {start.guessed && !looking ? (
          <div className={styles.two}>
            <button
              data-sx-feature="welcome_start_not_ours"
              type="button"
              className={shell.quiet}
              disabled={busy}
              onClick={() => void ours(false)}
            >
              Not us
            </button>
            <button
              data-sx-feature="welcome_start_ours"
              type="button"
              className={shell.primary}
              disabled={busy}
              onClick={() => void ours(true)}
            >
              Yes, it’s us
            </button>
          </div>
        ) : (
          <button
            data-sx-feature="welcome_start_keep"
            type="button"
            className={shell.primary}
            disabled={busy || looking || typing !== null}
            aria-busy={busy || undefined}
            onClick={() => void keep()}
          >
            {busy ? (
              <LoaderCircle
                className={shell.turning}
                size={20}
                aria-hidden="true"
              />
            ) : null}
            {kept > 0
              ? `Keep ${kept === 1 ? "this" : `these ${kept}`}`
              : "Next"}
          </button>
        )}
      </div>
    </>
  );
}

const modeOf = (id: FactId) =>
  id === "phone" ? "tel" : id === "email" ? "email" : "text";

function FactRow({
  fact,
  sure,
  busy,
  onType,
  onKeep,
}: {
  fact: Fact;
  /** A page we only guessed has nothing to keep yet. */
  sure: boolean;
  busy: boolean;
  onType: () => void;
  onKeep: (keep: boolean) => void;
}) {
  const { icon: Icon, label } = LOOK[fact.id];
  return (
    <div className={styles.fact} data-out={fact.kept ? undefined : ""}>
      <button
        data-sx-feature="welcome_start_fact_correct"
        type="button"
        className={styles.said}
        disabled={busy || !sure}
        aria-label={`${label}: ${fact.value}. Correct it`}
        onClick={onType}
      >
        <span className={styles.icon} aria-hidden="true">
          <Icon size={20} strokeWidth={2.1} />
        </span>
        <span>
          <small>{label}</small>
          <strong>{fact.value}</strong>
        </span>
      </button>
      {sure ? (
        <button
          data-sx-feature="welcome_start_fact_keep"
          type="button"
          role="checkbox"
          className={styles.tick}
          aria-checked={fact.kept}
          aria-label={`Keep ${label.toLowerCase()}`}
          disabled={busy}
          onClick={() => onKeep(!fact.kept)}
        >
          <span>
            <Check size={18} strokeWidth={3} aria-hidden="true" />
          </span>
        </button>
      ) : null}
    </div>
  );
}

/** A fact is corrected where it stands; Save is where the tick was. */
function Typing({
  label,
  value,
  max,
  mode,
  saving,
  onSave,
  onClose,
}: {
  label: string;
  value: string;
  max: number;
  mode: "text" | "tel" | "email" | "url";
  saving: boolean;
  onSave: (value: string) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState(value);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const box = field.current;
    box?.focus({ preventScroll: true });
    box?.setSelectionRange(box.value.length, box.value.length);
  }, []);
  useLayoutEffect(() => {
    const box = field.current;
    if (!box) return;
    box.style.height = "auto";
    if (box.scrollHeight) box.style.height = `${box.scrollHeight}px`;
  }, [text]);
  const save = () => {
    const next = text.trim();
    if (next === value.trim() && next) onClose();
    else if (next || value) onSave(next);
    else onClose();
  };
  return (
    <form
      className={styles.typing}
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <textarea
        data-sx-feature="welcome_start_fact_words"
        ref={field}
        rows={1}
        value={text}
        maxLength={max}
        inputMode={mode}
        aria-label={label}
        placeholder={label}
        enterKeyHint="done"
        autoCapitalize={mode === "text" ? undefined : "none"}
        readOnly={saving}
        onChange={(event) => setText(event.target.value.replace(/\n/g, " "))}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            save();
          } else if (event.key === "Escape") onClose();
        }}
      />
      <button
        data-sx-feature="welcome_start_fact_save"
        data-sx-kind="submit"
        type="submit"
        aria-label={text.trim() || !value ? "Save" : "Remove"}
        disabled={saving}
      >
        {saving ? (
          <LoaderCircle
            className={shell.turning}
            size={20}
            aria-hidden="true"
          />
        ) : (
          "Save"
        )}
      </button>
    </form>
  );
}

/* ---------- Founders Brain ---------- */

function Asking({
  start,
  onStart,
  onScreen,
  sender,
  titleId,
  heading,
  busy,
  setBusy,
  setFault,
  onAnswered,
}: Inside & { onAnswered: (questionId: string) => void }) {
  const question = start.questions[0];
  const [words, setWords] = useState<{ on: string; text: string }>({
    on: "",
    text: "",
  });
  const text = words.on === question?.id ? words.text : "";
  const field = useRef<HTMLTextAreaElement>(null);
  const put = (next: string) =>
    setWords({ on: question?.id ?? "", text: next.slice(0, MAX_ANSWER) });
  const { supported, listening, toggle } = useDictation({
    language: keptVoice(),
    onWords: (said) => {
      if (said) put([text.trim(), said].filter(Boolean).join(" "));
    },
    onFail: () => setFault("The microphone isn’t open. Type your answer."),
  });
  useLayoutEffect(() => {
    const box = field.current;
    if (!box) return;
    box.style.height = "auto";
    if (box.scrollHeight)
      box.style.height = `${Math.min(box.scrollHeight, 220)}px`;
  }, [text]);
  const asked = useRef(question?.id);
  useEffect(() => {
    if (asked.current === question?.id) return;
    asked.current = question?.id;
    heading.current?.focus({ preventScroll: true });
  }, [question?.id, heading]);

  async function settle(act: () => Promise<unknown>, learned: boolean) {
    if (busy || !question) return;
    setFault("");
    setBusy(true);
    try {
      await act();
      onStart(await readStart());
      if (learned) {
        haptic("success");
        onAnswered(question.id);
      }
    } catch (error) {
      setFault(reason(error));
    }
    setBusy(false);
  }
  async function on() {
    if (busy) return;
    setFault("");
    setBusy(true);
    try {
      onStart(await goStep("leads", sender));
      onScreen("leads");
    } catch (error) {
      setFault(reason(error));
    }
    setBusy(false);
  }

  if (!question)
    return (
      <>
        <h1
          id={titleId}
          ref={heading}
          tabIndex={-1}
          className={`${shell.title} ${styles.title}`}
        >
          {start.knows > 0
            ? `Your brain knows ${start.knows} ${start.knows === 1 ? "thing" : "things"}`
            : "Your brain is ready"}
        </h1>
        <div className={shell.foot}>
          <button
            data-sx-feature="welcome_start_to_leads"
            type="button"
            className={shell.primary}
            disabled={busy}
            onClick={() => void on()}
          >
            First leads
            <ArrowRight size={20} strokeWidth={2.4} aria-hidden="true" />
          </button>
        </div>
      </>
    );
  return (
    <form
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        if (text.trim())
          void settle(() => saveAnswer(question.id, text.trim()), true);
        else field.current?.focus();
      }}
    >
      <p className={styles.place}>Founders Brain</p>
      <h1
        id={titleId}
        ref={heading}
        tabIndex={-1}
        className={`${shell.title} ${styles.title}`}
        key={question.id}
      >
        {question.text}
      </h1>
      <div className={styles.answer} data-listening={listening || undefined}>
        <textarea
          data-sx-feature="welcome_start_answer_words"
          ref={field}
          rows={2}
          value={text}
          maxLength={MAX_ANSWER}
          aria-labelledby={titleId}
          placeholder={
            listening
              ? "Listening"
              : supported
                ? "Speak or type"
                : "Type your answer"
          }
          readOnly={busy}
          onChange={(event) => put(event.target.value)}
        />
        {supported ? (
          <button
            data-sx-feature="welcome_start_answer_speak"
            type="button"
            aria-pressed={listening}
            aria-label={listening ? "Stop" : "Speak"}
            disabled={busy}
            onClick={toggle}
          >
            {listening ? (
              <Square size={20} fill="currentColor" aria-hidden="true" />
            ) : (
              <Mic size={24} aria-hidden="true" />
            )}
          </button>
        ) : null}
      </div>
      <div className={`${shell.foot} ${styles.two}`}>
        <button
          data-sx-feature="welcome_start_question_skip"
          type="button"
          className={shell.quiet}
          disabled={busy || listening}
          onClick={() => void settle(() => skipQuestion(question.id), false)}
        >
          Skip
        </button>
        <button
          data-sx-feature="welcome_start_answer_save"
          data-sx-kind="submit"
          type="submit"
          className={shell.primary}
          disabled={busy || listening}
        >
          {busy ? (
            <LoaderCircle
              className={shell.turning}
              size={20}
              aria-hidden="true"
            />
          ) : null}
          Next
        </button>
      </div>
    </form>
  );
}
