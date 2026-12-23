"use client";

/**
 * One pair of leads side by side: is this one person? What both say stands
 * once, across the two; what differs stands under each. Merge keeps one lead
 * with both histories (the manager may keep the other one, and says who keeps
 * it when two sellers worked on them lately); Two people takes the pair off
 * the list for good.
 */
import { Check, Merge as MergeIcon } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { commandId, LeadsError } from "../../leads/leads-client";
import family from "../../organisation/family.module.css";
import { Initials } from "../../organisation/family";
import { MemberFace } from "../../people/member-photos";
import { SlideText } from "../../report-library/call-parts";
import { Address } from "../../ui/address";
import { DidntLoad, LOAD_DEADLINE_MS } from "../../ui/didnt-load";
import { Sheet } from "../../ui/sheet";
import {
  mergeLeads,
  pairFacts,
  pairReason,
  readPair,
  shortNames,
  twoPeople,
  type DuplicateCompare,
  type DuplicateLead,
  type DuplicatePair,
  type DuplicateQueue,
  type Fact,
  type Merge,
} from "./duplicates-client";
import styles from "./duplicates.module.css";
import { useLeadLink } from "../../leads/use-lead-link";

export type PairSheetProps = {
  pairId: string;
  /** What the list already says of it; null when a link led here. */
  known: DuplicatePair | null;
  open: boolean;
  onClose: () => void;
  onMerged: (merge: Merge, pairId: string) => void;
  onTwoPeople: (queue: DuplicateQueue, pairId: string) => void;
  /** Decided by someone else meanwhile, or a lead is gone. */
  onGone: (words: string, pairId: string) => void;
};

const WHY: Record<string, string> = {
  active: ", who worked on it lately",
  first: ", who had it first",
};

function Person({
  lead,
  stays,
  ready,
  onKeep,
}: {
  lead: DuplicateLead;
  stays: boolean;
  ready: boolean;
  onKeep: () => void;
}) {
  const leadLink = useLeadLink();
  return (
    <div className={styles.person} data-stays={stays || undefined}>
      <Link
        data-sx-feature="settings_duplicates_lead_open"
        className={styles.who}
        {...leadLink(lead.lead_id)}
        aria-label={`Open ${lead.name}`}
      >
        <span className={styles.face}>
          <Initials id={lead.lead_id} name={lead.name} size={52} />
        </span>
        <strong>
          <SlideText>{lead.name}</SlideText>
        </strong>
      </Link>
      <button
        data-sx-feature="settings_duplicates_keep"
        type="button"
        className={styles.keep}
        aria-pressed={stays}
        aria-label={stays ? `${lead.name} stays` : `Keep ${lead.name} instead`}
        disabled={!ready}
        onClick={onKeep}
      >
        {stays ? (
          <>
            <Check size={14} strokeWidth={2.75} aria-hidden="true" />
            Stays
          </>
        ) : (
          "Keep this"
        )}
      </button>
    </div>
  );
}

/** One value, drawn as what it is: a seller has a face, an email its breaks. */
function Value({
  fact,
  words,
  lead,
}: {
  fact: Pick<Fact, "key">;
  words: string | null;
  lead: DuplicateLead;
}) {
  if (!words)
    return (
      <span className={styles.none}>
        {fact.key === "seller" ? "Nobody" : "None"}
      </span>
    );
  if (fact.key === "seller" && lead.owner_person_id)
    return (
      <span className={styles.seller}>
        <MemberFace
          id={lead.owner_person_id}
          name={lead.owner_name ?? words}
          size={22}
        />
        <SlideText>{words}</SlideText>
      </span>
    );
  if (fact.key === "email") return <Address value={words} />;
  return <>{words}</>;
}

/** Side by side there is room for a first name; one name alone stands whole. */
function sideBySide(fact: Fact): Fact {
  if (fact.key !== "seller" || fact.same) return fact;
  const short = shortNames([fact.first ?? "", fact.second ?? ""]);
  return { ...fact, first: short[0] || null, second: short[1] || null };
}

function Facts({ pair, ready }: { pair: DuplicatePair; ready: boolean }) {
  return (
    <dl className={styles.facts}>
      {pairFacts(pair)
        .map(sideBySide)
        .map((fact) => (
          <div key={fact.key} className={styles.fact} data-fact={fact.key}>
            <dt>{fact.label}</dt>
            {fact.same ? (
              <dd className={styles.both}>
                <Value fact={fact} words={fact.first} lead={pair.first} />
                <Check size={15} strokeWidth={2.75} aria-label="The same" />
              </dd>
            ) : (
              <>
                <dd>
                  <Value fact={fact} words={fact.first} lead={pair.first} />
                </dd>
                <dd>
                  <Value fact={fact} words={fact.second} lead={pair.second} />
                </dd>
              </>
            )}
          </div>
        ))}
      {/* How much each was worked on comes with the comparison itself. */}
      {ready ? null : (
        <div className={styles.fact} aria-hidden="true">
          <dt>Worked</dt>
          <dd data-ghost="" />
          <dd data-ghost="" />
        </div>
      )}
    </dl>
  );
}

/** Who has the lead after a merge: said, or asked where two worked on it. */
function Keeper({
  compare,
  owner,
  onOwner,
  disabled,
}: {
  compare: DuplicateCompare;
  owner: string | null;
  onOwner: (person: string) => void;
  disabled: boolean;
}) {
  if (compare.choose_owner) {
    const names = shortNames(compare.owner_choices.map(({ name }) => name));
    return (
      <div
        className={styles.keeper}
        data-ask=""
        role="group"
        aria-label="Who keeps it"
      >
        <span>Who keeps it?</span>
        <span className={styles.choices}>
          {compare.owner_choices.map(({ person_id: id, name }, at) => (
            <button
              data-sx-feature="settings_duplicates_seller"
              data-sx-kind="change"
              data-sx-value="custom"
              key={id}
              type="button"
              aria-pressed={id === owner}
              aria-label={name}
              disabled={disabled}
              onClick={() => onOwner(id)}
            >
              <MemberFace id={id} name={name} size={26} />
              {names[at]}
            </button>
          ))}
        </span>
      </div>
    );
  }
  const { owner_person_id: id, owner_name: name } = compare;
  return (
    <p className={styles.keeper}>
      {id && name ? (
        <>
          <MemberFace id={id} name={name} size={26} />
          <span>
            Stays with <b>{name}</b>
            {WHY[compare.owner_why] ?? ""}
          </span>
        </>
      ) : (
        <span>No seller has it yet</span>
      )}
    </p>
  );
}

function Outline() {
  return (
    <div className={styles.outline} role="status" aria-label="Loading">
      <div className={styles.people} aria-hidden="true">
        {[0, 1].map((side) => (
          <div key={side} className={styles.person}>
            <span className={styles.who}>
              <span className={styles.ghostFace} />
              <strong>
                <span className={styles.ghostLine} />
              </strong>
            </span>
            <span className={styles.ghostPill} />
          </div>
        ))}
      </div>
      <dl className={styles.facts} aria-hidden="true">
        {[0, 1, 2, 3, 4, 5, 6, 7].map((row) => (
          <div key={row} className={styles.fact}>
            <dt data-ghost="" />
            <dd data-ghost="" />
            <dd data-ghost="" />
          </div>
        ))}
      </dl>
    </div>
  );
}

export function PairSheet({
  pairId,
  known,
  open,
  onClose,
  onMerged,
  onTwoPeople,
  onGone,
}: PairSheetProps) {
  const [compare, setCompare] = useState<DuplicateCompare | null>(null);
  const [failed, setFailed] = useState(false);
  const [turn, setTurn] = useState(0);
  const [keep, setKeep] = useState<string | null>(null);
  const [owner, setOwner] = useState<string | null>(null);
  const [busy, setBusy] = useState<"merge" | "two" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // One opening is one decision: a tap sent again is the same one.
  const [commands] = useState(() => ({ merge: commandId(), two: commandId() }));
  const working = useRef(false);
  const gone = useRef(onGone);
  useEffect(() => {
    gone.current = onGone;
  });

  useEffect(() => {
    const controller = new AbortController();
    // Late, it says so with Try again; an answer that comes after all is taken.
    const late = window.setTimeout(() => setFailed(true), LOAD_DEADLINE_MS);
    readPair(pairId, controller.signal).then(
      (next) => {
        if (controller.signal.aborted) return;
        window.clearTimeout(late);
        setFailed(false);
        setCompare(next);
        setOwner(next.owner_person_id);
      },
      (reason: unknown) => {
        if (controller.signal.aborted) return;
        window.clearTimeout(late);
        if (reason instanceof LeadsError && reason.status === 404)
          gone.current(reason.message, pairId);
        else setFailed(true);
      },
    );
    return () => {
      window.clearTimeout(late);
      controller.abort();
    };
  }, [pairId, turn]);

  const pair = compare?.pair ?? known;
  const kept = keep ?? compare?.keep_lead_id ?? null;
  const ready = compare !== null && busy === null;

  const decide = async (which: "merge" | "two", send: () => Promise<void>) => {
    if (working.current) return;
    working.current = true;
    setBusy(which);
    setProblem(null);
    try {
      await send();
    } catch (reason) {
      const status = reason instanceof LeadsError ? reason.status : 0;
      const words =
        reason instanceof LeadsError
          ? reason.message
          : "Something went wrong. Try again.";
      if (status === 404 || status === 409) onGone(words, pairId);
      else setProblem(words);
    } finally {
      working.current = false;
      setBusy(null);
    }
  };

  let body: ReactNode;
  if (!pair) body = failed ? null : <Outline />;
  else
    body = (
      <>
        <div className={styles.people}>
          {[pair.first, pair.second].map((lead) => (
            <Person
              key={lead.lead_id}
              lead={lead}
              stays={lead.lead_id === kept}
              ready={ready}
              onKeep={() => setKeep(lead.lead_id)}
            />
          ))}
        </div>
        <Facts pair={pair} ready={compare !== null || failed} />
      </>
    );

  return (
    <Sheet
      data-sx-feature="settings_duplicates_pair"
      open={open}
      onClose={onClose}
      wide="center"
      title="Same person?"
      description={
        pair ? (
          pairReason(pair, 2)
        ) : failed ? undefined : (
          <span className={styles.ghostLine} aria-hidden="true" />
        )
      }
      footer={
        <div className={styles.decide}>
          {compare ? (
            <Keeper
              compare={compare}
              owner={owner}
              onOwner={setOwner}
              disabled={busy !== null}
            />
          ) : failed ? null : (
            <p className={styles.keeper} aria-hidden="true">
              <span className={styles.ghostLine} />
            </p>
          )}
          {problem ? (
            <p className={styles.problem} role="alert">
              {problem}
            </p>
          ) : (
            <p className={styles.after}>
              Both histories stay. Take it back within 30 days.
            </p>
          )}
          <button
            data-sx-feature="settings_duplicates_two_people"
            type="button"
            className={family.neutral}
            disabled={!pair || busy !== null}
            onClick={() =>
              void decide("two", async () =>
                onTwoPeople(await twoPeople(pairId, commands.two), pairId),
              )
            }
          >
            {busy === "two" ? "Saving…" : "Two people"}
          </button>
          <button
            data-sx-feature="settings_duplicates_merge"
            type="button"
            className={family.primary}
            disabled={!ready || !pair || !kept}
            aria-busy={busy === "merge" || undefined}
            onClick={() =>
              void decide("merge", async () => {
                if (!pair || !kept || !compare) return;
                onMerged(
                  await mergeLeads({
                    commandId: commands.merge,
                    leadIds: [pair.first.lead_id, pair.second.lead_id],
                    keep: kept,
                    owner: compare.choose_owner ? owner : null,
                  }),
                  pairId,
                );
              })
            }
          >
            <MergeIcon size={17} strokeWidth={2.25} aria-hidden="true" />
            {busy === "merge" ? "Merging…" : "Merge"}
          </button>
        </div>
      }
    >
      <div className={styles.compare}>
        {/* First: below what the list already said it would be out of sight. */}
        {failed ? (
          <DidntLoad
            what="This pair"
            note="Nothing was changed."
            onRetry={() => {
              setFailed(false);
              setTurn((value) => value + 1);
            }}
          />
        ) : null}
        {body}
      </div>
    </Sheet>
  );
}
