"use client";

/**
 * Settings, Duplicates: the leads that may be one person, for owners, admins
 * and managers. Each pair says why it stands here; opened, the two people
 * stand side by side (pair-sheet.tsx), to be merged or said to be two. What
 * was merged stands below until its last day to be taken back.
 */
import { Check, ChevronRight, Copy, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { identityOf } from "../../calls-cache";
import { commandId, LeadsError } from "../../leads/leads-client";
import { dismissNotice, notify } from "../../notice-center";
import { Initials } from "../../organisation/family";
import family from "../../organisation/family.module.css";
import { SlideText } from "../../report-library/call-parts";
import { STEP_KEY } from "../../shell/step-back";
import { DidntLoad, LOAD_DEADLINE_MS } from "../../ui/didnt-load";
import { haptic } from "../../ui/haptics";
import { late } from "../../ui/late";
import { ReadyParts } from "../../ui/ready-parts";
import { MemberFace } from "../../people/member-photos";
import { useWorkspaceAccess } from "../../workspace-access";
import { useCanHere } from "../../workspace-role";
import { useInOrganisation } from "../settings-hub";
import {
  lastDay,
  lookAgain,
  mergeLeads,
  mergeName,
  pairName,
  pairReason,
  readDuplicates,
  readMerges,
  sayWaiting,
  shortNames,
  takeBack,
  type DuplicatePair,
  type DuplicateQueue,
  type Merge,
} from "./duplicates-client";
import styles from "./duplicates.module.css";
import { useLeadLink } from "../../leads/use-lead-link";

const PairSheet = late(() =>
  import("./pair-sheet").then((module) => module.PairSheet),
);
/** What a tap opens, here before the tap. */
const NEXT = [PairSheet];

/** A decided row closes for this long; the list is read again after it. */
const LEAVE_MS = 420;
/** "Nothing new" stands this long where "Look again" was. */
const LOOKED_MS = 4_000;
const NOBODY: ReadonlySet<string> = new Set();
const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The pair a lead's page led here for (?pair=<id>). */
function askedPair(): string | null {
  const id = new URLSearchParams(window.location.search).get("pair");
  return id && ID.test(id) ? id : null;
}

/** It opens once: Back and a reload find the list. */
function forgetAsked() {
  const here = new URL(window.location.href);
  here.searchParams.delete("pair");
  // The same step of the visit (step-back.ts), without the router's own mark,
  // so the router follows.
  const { [STEP_KEY]: step } = (window.history.state ?? {}) as Record<
    string,
    unknown
  >;
  window.history.replaceState(
    { [STEP_KEY]: step },
    "",
    `${here.pathname}${here.search}${here.hash}`,
  );
}

const wordsOf = (reason: unknown) =>
  reason instanceof LeadsError
    ? reason.message
    : "Something went wrong. Try again.";

function Faces({
  first,
  second,
}: {
  first: { id: string; name: string };
  second: { id: string; name: string };
}) {
  return (
    <span className={styles.faces}>
      <Initials id={first.id} name={first.name} size={34} />
      <Initials id={second.id} name={second.name} size={34} />
    </span>
  );
}

/** Whose leads they are, where a computer has the room. */
function Sellers({ pair: { first, second } }: { pair: DuplicatePair }) {
  const people = new Map<string, string>();
  for (const { owner_person_id: id, owner_name: name } of [first, second])
    if (id && name) people.set(id, name);
  const names = shortNames([...people.values()]);
  return [...people].map(([id, name], at) => (
    <span key={id} className={styles.sellerOf}>
      <MemberFace id={id} name={name} size={24} />
      {names[at]}
    </span>
  ));
}

function PairRow({
  pair,
  leaving,
  onOpen,
}: {
  pair: DuplicatePair;
  leaving: boolean;
  onOpen: () => void;
}) {
  const { first, second } = pair;
  return (
    <li className={styles.fold} data-leaving={leaving || undefined}>
      <div>
        <button
          data-sx-feature="settings_duplicates_pair_open"
          type="button"
          className={`${family.row} ${styles.row}`}
          disabled={leaving}
          onClick={onOpen}
        >
          <Faces
            first={{ id: first.lead_id, name: first.name }}
            second={{ id: second.lead_id, name: second.name }}
          />
          <span className={family.rowText}>
            <span className={styles.name}>
              <SlideText>{pairName(first.name, second.name)}</SlideText>
            </span>
            <span className={styles.why}>{pairReason(pair)}</span>
          </span>
          <span className={family.rowEnd}>
            <span className={styles.sellers}>
              <Sellers pair={pair} />
            </span>
            <ChevronRight className={family.chevron} aria-hidden="true" />
          </span>
        </button>
      </div>
    </li>
  );
}

function MergeRow({
  merge,
  leaving,
  busy,
  onBack,
}: {
  merge: Merge;
  leaving: boolean;
  busy: boolean;
  onBack: () => void;
}) {
  const leadLink = useLeadLink();
  return (
    <li className={styles.fold} data-leaving={leaving || undefined}>
      <div>
        <div className={`${family.row} ${styles.row}`}>
          <Initials id={merge.kept_lead_id} name={merge.kept_name} size={34} />
          <Link
            data-sx-feature="settings_duplicates_lead_open"
            className={`${family.rowText} ${styles.kept}`}
            {...leadLink(merge.kept_lead_id)}
          >
            <span className={styles.name}>
              <SlideText>{mergeName(merge)}</SlideText>
            </span>
            <span className={styles.why}>
              Until {lastDay(merge.undo_until)}
            </span>
          </Link>
          <button
            data-sx-feature="settings_duplicates_take_back"
            type="button"
            className={`${family.neutral} ${styles.back}`}
            disabled={busy || leaving}
            aria-busy={busy || undefined}
            aria-label={`Take back the merge of ${mergeName(merge)}`}
            onClick={onBack}
          >
            {busy ? "Taking back…" : "Take back"}
          </button>
        </div>
      </div>
    </li>
  );
}

/** Rows on their way: the rows' own lines, so nothing moves when they come. */
export function DuplicatesOutline() {
  return (
    <div className={styles.part} role="status" aria-label="Loading duplicates">
      <div className={styles.head} aria-hidden="true">
        <span className={styles.ghostLine} />
        <span className={styles.ghostPill} />
      </div>
      <ul
        className={`${family.card} ${styles.list}`}
        aria-hidden="true"
        data-card=""
      >
        {[74, 58, 82].map((width) => (
          <li key={width} className={styles.fold}>
            <div className={`${family.row} ${styles.row}`}>
              <span className={styles.faces}>
                <span className={styles.ghostFace} />
                <span className={styles.ghostFace} />
              </span>
              <span className={family.rowText}>
                <span className={styles.name}>
                  <GhostWords width={width} />
                </span>
                <span className={styles.why}>
                  <GhostWords width={width + 8} />
                  {/* On a phone the reason takes a second line. */}
                  <GhostWords width={width - 22} phone />
                </span>
              </span>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function GhostWords({ width, phone }: { width: number; phone?: boolean }) {
  return (
    <span className={styles.ghostWords} data-phone={phone || undefined}>
      <span className={styles.ghostLine} style={{ width: `${width}%` }} />
    </span>
  );
}

/** A seller, or a workspace of your own: nothing is read. */
function NotYours() {
  return (
    <div className={`${family.card} ${styles.calm}`} data-card="">
      <span className={styles.mark} aria-hidden="true">
        <Copy size={22} strokeWidth={2} />
      </span>
      <h2>Owners and managers check duplicates</h2>
      <Link
        data-sx-feature="settings_duplicates_all_settings"
        className={family.neutral}
        href="/settings"
      >
        All settings
      </Link>
    </div>
  );
}

function LookButton({
  looking,
  looked,
  onLook,
}: {
  looking: boolean;
  /** What the last look brought, for a moment. */
  looked: string | null;
  onLook: () => void;
}) {
  return (
    <button
      data-sx-feature="settings_duplicates_look_again"
      type="button"
      className={`${family.neutral} ${styles.look}`}
      disabled={looking}
      data-looking={looking || undefined}
      onClick={onLook}
    >
      {looked ? (
        <Check size={15} strokeWidth={2.75} aria-hidden="true" />
      ) : (
        <RefreshCw size={15} strokeWidth={2.25} aria-hidden="true" />
      )}
      <span aria-live="polite">
        {looking ? "Looking…" : (looked ?? "Look again")}
      </span>
    </button>
  );
}

function Duplicates() {
  const owner = identityOf(useWorkspaceAccess()?.context);
  const [queue, setQueue] = useState<DuplicateQueue | null>(null);
  const [merges, setMerges] = useState<readonly Merge[]>([]);
  const [failed, setFailed] = useState<false | "failed" | "refused">(false);
  const [turn, setTurn] = useState(0);
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(NOBODY);
  const [opened, setOpened] = useState<{
    pairId: string;
    round: number;
    open: boolean;
  } | null>(null);
  const [looking, setLooking] = useState(false);
  const [looked, setLooked] = useState<string | null>(null);
  const [taking, setTaking] = useState<ReadonlySet<string>>(NOBODY);
  // An answer asked for before a decision says what was so before it.
  const decided = useRef(0);
  const latest = useRef(queue);
  useEffect(() => {
    latest.current = queue;
  }, [queue]);
  const working = useRef(new Set<string>());
  const commands = useRef(new Map<string, string>());
  const timers = useRef(new Set<number>());
  const list = useRef<HTMLUListElement>(null);
  // The row that held the focus is gone: the list keeps the place.
  const placeLost = useRef(false);

  useEffect(() => {
    const all = timers.current;
    return () => all.forEach((timer) => window.clearTimeout(timer));
  }, []);
  const after = useCallback((ms: number, run: () => void) => {
    const timer = window.setTimeout(() => {
      timers.current.delete(timer);
      run();
    }, ms);
    timers.current.add(timer);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const asked = decided.current;
    const stands = () => !signal.aborted && decided.current === asked;
    // Late, it says so with Try again; an answer that comes after all is taken.
    const late = window.setTimeout(
      () => setFailed((now) => now || "failed"),
      LOAD_DEADLINE_MS,
    );
    readDuplicates(signal).then(
      (next) => {
        window.clearTimeout(late);
        if (!stands()) return;
        setQueue(next);
        setFailed(false);
      },
      (reason: unknown) => {
        window.clearTimeout(late);
        if (!stands()) return;
        setFailed(
          reason instanceof LeadsError && reason.status === 403
            ? "refused"
            : "failed",
        );
      },
    );
    readMerges(signal).then(
      (next) => {
        if (stands()) setMerges(next);
      },
      // What was merged on this page stands by itself.
      () => undefined,
    );
    return () => {
      window.clearTimeout(late);
      controller.abort();
    };
  }, [turn]);

  // The menu's number follows the page.
  const total = queue?.total ?? null;
  useEffect(() => {
    if (total !== null) sayWaiting(owner, total);
  }, [owner, total]);

  // A lead's page led here for one pair: it opens by itself.
  const open = useCallback((pairId: string) => {
    setOpened((now) => ({ pairId, round: (now?.round ?? 0) + 1, open: true }));
  }, []);
  useEffect(() => {
    const pairId = askedPair();
    if (!pairId) return;
    const timer = window.setTimeout(() => {
      // Before the sheet takes its own step in the history.
      forgetAsked();
      open(pairId);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [open]);
  /** Closes this pair; another one opened meanwhile stays. */
  const close = useCallback((pairId: string) => {
    setOpened((now) =>
      now?.pairId === pairId ? { ...now, open: false } : now,
    );
  }, []);

  /** These rows close, then the list is read again as it is now. */
  const settle = useCallback(
    (ids: readonly string[], next: () => void) => {
      decided.current += 1;
      setLeaving((now) => new Set([...now, ...ids]));
      after(LEAVE_MS, () => {
        placeLost.current = true;
        next();
        setLeaving(
          (now) => new Set([...now].filter((id) => !ids.includes(id))),
        );
        setTurn((value) => value + 1);
      });
    },
    [after],
  );
  useEffect(() => {
    if (!placeLost.current) return;
    placeLost.current = false;
    if (document.activeElement === document.body)
      list.current?.focus({ preventScroll: true });
  }, [queue, merges]);

  /** The pairs the server took off the list with this decision. */
  const drop = useCallback(
    (which: (pair: DuplicatePair) => boolean) => {
      const before = latest.current;
      const gone = (before?.pairs ?? [])
        .filter(which)
        .map((one) => one.pair_id);
      // The menu says it at once, also when this page was left meanwhile.
      if (before) sayWaiting(owner, Math.max(0, before.total - gone.length));
      settle(gone, () =>
        setQueue((now) => {
          if (!now) return now;
          const pairs = now.pairs.filter((one) => !gone.includes(one.pair_id));
          return {
            ...now,
            pairs,
            total: Math.max(
              pairs.length,
              now.total - (now.pairs.length - pairs.length),
            ),
          };
        }),
      );
    },
    [owner, settle],
  );

  const command = (key: string) => {
    const known = commands.current.get(key) ?? commandId();
    commands.current.set(key, known);
    return known;
  };

  const showMerge = (merge: Merge) =>
    setMerges((now) => [
      merge,
      ...now.filter((one) => one.merge_id !== merge.merge_id),
    ]);

  const backAgain = async (merge: Merge) => {
    const key = `back:${merge.merge_id}`;
    if (working.current.has(key)) return;
    working.current.add(key);
    setTaking((now) => new Set([...now, merge.merge_id]));
    try {
      await takeBack(merge.merge_id, command(key));
      haptic("success");
      settle([merge.merge_id], () =>
        setMerges((now) =>
          now.filter((one) => one.merge_id !== merge.merge_id),
        ),
      );
      notify({
        id: `duplicate-${merge.merge_id}`,
        tone: "success",
        title: "Two leads again",
        message: pairName(merge.kept_name, merge.merged_name),
        action: {
          label: "Merge again",
          icon: "none",
          run: () => void mergeAgain(merge),
        },
        timeout: 8_000,
      });
    } catch (reason) {
      notify({
        id: `duplicate-${merge.merge_id}`,
        tone: "error",
        title: "Not taken back",
        message: wordsOf(reason),
        noReport: true,
      });
      setTurn((value) => value + 1);
    } finally {
      working.current.delete(key);
      setTaking(
        (now) => new Set([...now].filter((id) => id !== merge.merge_id)),
      );
    }
  };

  const tellMerged = (merge: Merge) => {
    haptic("success");
    notify({
      id: `duplicate-${merge.merge_id}`,
      tone: "success",
      title: `Merged into ${merge.kept_name}`,
      message: merge.owner_name ? `${merge.owner_name} keeps it` : undefined,
      action: {
        label: "Take back",
        icon: "none",
        run: () => void backAgain(merge),
      },
      timeout: 8_000,
    });
  };

  const mergeAgain = async (merge: Merge) => {
    const key = `again:${merge.merge_id}`;
    if (working.current.has(key)) return;
    working.current.add(key);
    try {
      const next = await mergeLeads({
        commandId: command(key),
        leadIds: [merge.kept_lead_id, merge.merged_lead_id],
        keep: merge.kept_lead_id,
        owner: merge.owner_why === "chosen" ? merge.owner_person_id : null,
      });
      dismissNotice(`duplicate-${merge.merge_id}`);
      settle([], () => showMerge(next));
      tellMerged(next);
    } catch (reason) {
      notify({
        id: `duplicate-${merge.merge_id}`,
        tone: "error",
        title: "Not merged",
        message: wordsOf(reason),
        noReport: true,
      });
      // It may have been merged all the same: the list says how it stands.
      setTurn((value) => value + 1);
    } finally {
      working.current.delete(key);
    }
  };

  const look = async () => {
    if (working.current.has("look")) return;
    working.current.add("look");
    setLooking(true);
    setLooked(null);
    const before = new Set(queue?.pairs.map((pair) => pair.pair_id));
    const asked = decided.current;
    try {
      const next = await lookAgain();
      // A pair decided while it looked: the list as it is after both.
      if (decided.current !== asked) setTurn((value) => value + 1);
      else {
        decided.current += 1;
        setQueue(next);
      }
      setFailed(false);
      const fresh = next.pairs.filter(
        (pair) => !before.has(pair.pair_id),
      ).length;
      setLooked(fresh ? `${fresh} new` : "Nothing new");
      after(LOOKED_MS, () => setLooked(null));
    } catch (reason) {
      notify({
        id: "duplicates-look",
        tone: "error",
        title: "Couldn't look again",
        message: wordsOf(reason),
        noReport: true,
      });
      setTurn((value) => value + 1);
    } finally {
      working.current.delete("look");
      setLooking(false);
    }
  };

  const known = useMemo(
    () => queue?.pairs.find((pair) => pair.pair_id === opened?.pairId) ?? null,
    [opened?.pairId, queue],
  );

  const sheet = opened ? (
    <PairSheet
      key={`${opened.pairId}:${opened.round}`}
      pairId={opened.pairId}
      known={known}
      open={opened.open}
      onClose={() => close(opened.pairId)}
      onMerged={(merge, pairId) => {
        close(pairId);
        showMerge(merge);
        drop((pair) =>
          [pair.first.lead_id, pair.second.lead_id].includes(
            merge.merged_lead_id,
          ),
        );
        tellMerged(merge);
      }}
      onTwoPeople={(_, pairId) => {
        close(pairId);
        drop((pair) => pair.pair_id === pairId);
        haptic("success");
        notify({
          id: `duplicate-${pairId}`,
          tone: "success",
          title: "Two people, won't ask again",
          timeout: 5_000,
        });
      }}
      onGone={(words, pairId) => {
        close(pairId);
        drop((pair) => pair.pair_id === pairId);
        notify({
          id: `duplicate-${pairId}`,
          tone: "info",
          title: words,
          timeout: 8_000,
        });
      }}
    />
  ) : null;

  if (failed === "refused") return <NotYours />;
  // Rows on their way, the first ones and the next.
  const onTheirWay = failed ? (
    <DidntLoad
      what="Duplicates"
      note="Your leads are safe."
      onRetry={() => {
        setFailed(false);
        setTurn((value) => value + 1);
      }}
    />
  ) : (
    <DuplicatesOutline />
  );
  if (!queue)
    return (
      <>
        {onTheirWay}
        {sheet}
      </>
    );

  const lookButton = (
    <LookButton looking={looking} looked={looked} onLook={() => void look()} />
  );
  return (
    <div className={styles.page}>
      {queue.pairs.length ? (
        <section aria-label="To check" className={styles.part}>
          <div className={styles.head}>
            <h2>{queue.total.toLocaleString("en-IN")} to check</h2>
            {lookButton}
          </div>
          <ul
            ref={list}
            tabIndex={-1}
            className={`${family.card} ${styles.list}`}
            data-card=""
          >
            {queue.pairs.map((pair) => (
              <PairRow
                key={pair.pair_id}
                pair={pair}
                leaving={leaving.has(pair.pair_id)}
                onOpen={() => open(pair.pair_id)}
              />
            ))}
          </ul>
          {queue.total > queue.pairs.length ? (
            <p className={styles.more}>
              The {queue.pairs.length} likeliest are here. The rest follow as
              you decide.
            </p>
          ) : null}
        </section>
      ) : queue.total ? (
        onTheirWay
      ) : (
        <section
          className={`${family.card} ${styles.calm}`}
          data-card=""
          aria-label="Duplicates"
        >
          <span className={styles.pairMark} aria-hidden="true">
            <i />
            <i />
            <b>
              <Check size={18} strokeWidth={3} />
            </b>
          </span>
          <h2>No duplicates</h2>
          <p>New leads are checked as they come in.</p>
          {lookButton}
        </section>
      )}
      {merges.length ? (
        <section aria-label="Merged" className={styles.part}>
          <div className={styles.head}>
            <h2>Merged</h2>
          </div>
          <ul className={`${family.card} ${styles.list}`} data-card="">
            {merges.map((merge) => (
              <MergeRow
                key={merge.merge_id}
                merge={merge}
                leaving={leaving.has(merge.merge_id)}
                busy={taking.has(merge.merge_id)}
                onBack={() => void backAgain(merge)}
              />
            ))}
          </ul>
        </section>
      ) : null}
      {sheet}
      <ReadyParts parts={NEXT} />
    </div>
  );
}

export function DuplicatesSection() {
  const inOrganisation = useInOrganisation();
  const may = useCanHere()("leads.manage");
  // The role is still on its way: no page for someone it is not for.
  if (may === null) return <DuplicatesOutline />;
  return may && inOrganisation ? <Duplicates /> : <NotYours />;
}
