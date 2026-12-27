"use client";

/**
 * "What the AI knows about Meera" on her page: one row, shut until it is
 * tapped. Each line says where it comes from; a tap puts it right or deletes
 * it, and the next answer goes by that. No row while nothing is known.
 */
import { ChevronRight, Sparkles, Trash2 } from "lucide-react";
import { useCallback, useEffect, useId, useState, type FormEvent } from "react";

import { Fold } from "../leads/lead-fold";
import now from "../leads/lead-now.module.css";
import { LeadsError } from "../leads/leads-client";
import { notify } from "../notice-center";
import { haptic } from "../ui/haptics";
import { Button } from "../ui/kit";
import { Sheet } from "../ui/sheet";
import {
  correctFact,
  forgetFact,
  readMemory,
  type KnownFact,
  type LeadMemory,
} from "./client";
import styles from "./memory.module.css";
import { dayWords, fromWords, hintOf, isEmpty, wasWords } from "./words";

const LONGEST = 80;

export function KnownCard({
  leadId,
  name,
  news,
}: {
  leadId: string;
  /** Their first name. */
  name: string;
  /** Changes when something new was said or done with this lead. */
  news?: string | number;
}) {
  const [memory, setMemory] = useState<{
    leadId: string;
    is: LeadMemory;
  } | null>(null);
  const [open, setOpen] = useState(false);
  const [fact, setFact] = useState<KnownFact | null>(null);
  const load = useCallback(
    (signal?: AbortSignal) =>
      readMemory(leadId, signal)
        .then((is) => {
          if (!signal?.aborted && Array.isArray(is?.facts))
            setMemory({ leadId, is });
        })
        // Not this person's to see, or no connection: the row stays away.
        .catch(() => undefined),
    [leadId],
  );
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load, news]);

  const shown = memory?.leadId === leadId ? memory.is : null;
  if (!shown || (isEmpty(shown) && !fact)) return null;
  return (
    <div className={now.group}>
      <Fold
        title={`What the AI knows about ${name}`}
        hint={hintOf(shown)}
        icon={<Sparkles size={18} />}
        feature="lead_ai_memory"
        open={open}
        onToggle={(next) => {
          setOpen(next);
          if (next) void load();
        }}
      >
        <div className={styles.known}>
          {shown.facts.length ? (
            <ul className={styles.facts}>
              {shown.facts.map((one) => (
                <li key={one.id}>
                  <button
                    type="button"
                    data-sx-feature="lead_ai_memory_line"
                    aria-haspopup="dialog"
                    onClick={() => {
                      haptic("tap");
                      setFact(one);
                    }}
                  >
                    <span className={styles.label}>{one.label}</span>
                    <span className={styles.value}>
                      <strong>{one.value}</strong>
                      <small data-open={one.before ? "" : undefined}>
                        {one.before ? wasWords(one) : fromWords(one)}
                      </small>
                    </span>
                    <ChevronRight size={18} aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          <dl className={styles.rest}>
            {shown.writes ? (
              <div>
                <dt>Writes</dt>
                <dd>{shown.writes}</dd>
              </div>
            ) : null}
            {shown.sent.length ? (
              <div>
                <dt>Sent</dt>
                <dd>
                  {shown.sent.map((thing) => (
                    <span key={`${thing.name}${thing.at}`}>
                      {`${thing.name}, ${dayWords(thing.at)}`}
                    </span>
                  ))}
                </dd>
              </div>
            ) : null}
            {shown.calls.length ? (
              <div>
                <dt>From calls</dt>
                <dd>
                  {shown.calls.map((one) => (
                    <span key={`${one.label}${one.value}`}>{one.value}</span>
                  ))}
                  <small>Only when Google’s AI answers</small>
                </dd>
              </div>
            ) : null}
          </dl>
        </div>
      </Fold>
      <FactSheet
        key={fact?.id ?? "none"}
        fact={fact}
        onClose={() => setFact(null)}
        onSave={(value) => correctFact(leadId, fact!, value)}
        onForget={() => forgetFact(leadId, fact!)}
        onDone={(is) => {
          setMemory({ leadId, is });
          setFact(null);
        }}
        onChanged={() => {
          setFact(null);
          void load();
        }}
      />
    </div>
  );
}

function FactSheet({
  fact,
  onClose,
  onSave,
  onForget,
  onDone,
  onChanged,
}: {
  fact: KnownFact | null;
  onClose: () => void;
  onSave: (value: string) => Promise<LeadMemory>;
  onForget: () => Promise<LeadMemory>;
  onDone: (memory: LeadMemory) => void;
  /** Somebody else, or a new message, changed it meanwhile. */
  onChanged: () => void;
}) {
  const id = useId();
  const [value, setValue] = useState(fact?.value ?? "");
  const [busy, setBusy] = useState<"save" | "forget" | null>(null);
  // Why the words can't be kept: it stays beside them until they change.
  const [why, setWhy] = useState<string | null>(null);
  const said = value.trim();
  const same = said === fact?.value && !fact?.before;
  async function run(what: "save" | "forget") {
    if (!fact || busy) return;
    setBusy(what);
    try {
      const memory = await (what === "save" ? onSave(said) : onForget());
      haptic("success");
      notify({
        id: "ai-memory",
        tone: "success",
        title: what === "save" ? "Saved" : "Deleted",
      });
      onDone(memory);
    } catch (error) {
      haptic("error");
      const known = error instanceof LeadsError;
      if (known && error.status === 422) {
        setWhy(error.message);
        setBusy(null);
        return;
      }
      notify({
        id: "ai-memory",
        tone: "error",
        title: what === "save" ? "Not saved" : "Not deleted",
        message: known ? error.message : "Try again.",
      });
      setBusy(null);
      if (known && (error.status === 409 || error.status === 404)) onChanged();
    }
  }
  return (
    <Sheet
      open={fact !== null}
      onClose={onClose}
      title={fact?.label ?? ""}
      wide="center"
      data-sx-feature="lead_ai_memory_sheet"
    >
      {fact ? (
        <form
          className={styles.change}
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            if (said && !same) void run("save");
          }}
        >
          {fact.words ? (
            <blockquote>
              {`“${fact.words}”`}
              <footer>{fromWords(fact)}</footer>
            </blockquote>
          ) : null}
          {fact.before ? (
            <fieldset className={styles.picks}>
              <legend>Which one is right?</legend>
              {[fact.before, fact.value].map((one) => (
                <button
                  key={one}
                  type="button"
                  data-sx-feature="lead_ai_memory_pick"
                  aria-pressed={said === one}
                  onClick={() => {
                    haptic("tap");
                    setValue(one);
                    setWhy(null);
                  }}
                >
                  {one}
                </button>
              ))}
            </fieldset>
          ) : null}
          <label htmlFor={id}>What the AI goes by</label>
          <input
            id={id}
            value={value}
            maxLength={LONGEST}
            enterKeyHint="done"
            autoComplete="off"
            data-sx-feature="lead_ai_memory_value"
            aria-invalid={why ? true : undefined}
            aria-describedby={why ? `${id}-why` : undefined}
            onChange={(event) => {
              setValue(event.target.value);
              setWhy(null);
            }}
          />
          {why ? (
            <p id={`${id}-why`} className={styles.why} role="alert">
              {why}
            </p>
          ) : null}
          <div className={styles.acts}>
            <Button
              type="button"
              variant="ghost"
              data-sx-feature="lead_ai_memory_forget"
              disabled={busy !== null}
              onClick={() => void run("forget")}
            >
              <Trash2 size={18} aria-hidden="true" />
              Delete
            </Button>
            <Button
              type="submit"
              variant="primary"
              data-sx-feature="lead_ai_memory_save"
              disabled={busy !== null || !said || same}
            >
              {busy === "save"
                ? "Saving"
                : fact.before
                  ? "This is right"
                  : "Save"}
            </Button>
          </div>
        </form>
      ) : null}
    </Sheet>
  );
}
