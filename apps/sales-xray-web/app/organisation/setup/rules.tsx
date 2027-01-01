"use client";
import {
  AlarmClock,
  ArrowLeftRight,
  Bot,
  ChevronRight,
  Clock,
  Languages,
  MessageCircle,
  Minus,
  Plus,
  RefreshCw,
  Repeat2,
  Signpost,
  SlidersHorizontal,
  UsersRound,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { notify } from "../../notice-center";
import { RoutingRules } from "../../leads/routing-rules";
import {
  LeadsError,
  readTeam,
  runSweep,
  saveSettings,
  saveWorkHours,
  type RepView,
  type Team,
} from "../../leads/leads-client";
import { PermissionPanel } from "../../leads/permission-panel";
import { ResponseLadderPanel } from "../../leads/response-ladder";
import {
  ListsPanel,
  TeamView,
  useCanEditTeam,
  useStrictLanguage,
} from "../../leads/team-view";
import { SellerSheet } from "../../leads/seller-sheet";
import { readCallAi, type CallAiSettings } from "../../call-ai/call-ai-client";
import {
  PhoneFold,
  PhoneLine,
  PhoneRows,
  PhoneRowsGhost,
} from "../../settings/phone-rows";
import { useDesk } from "../../ui/desk";
import { Skeleton } from "../../ui/kit";
import family from "../family.module.css";
import { PersonDisplayName } from "../people/person-display-name";
import { useCanHere } from "../../workspace-role";
import {
  Face,
  LeadSplitCard,
  LeadSplitRows,
  perTen,
  useLeadSplit,
  type LeadSplitState,
} from "./lead-split";
import {
  limitsWords,
  MessageLimitsCard,
  useMessageLimits,
  type MessageLimitsState,
} from "./message-limits";
import { MessageSenders } from "./message-senders";
import { OnOff } from "./on-off";
import {
  clock,
  dayWords,
  hoursChanged,
  hoursDraft,
  hoursPayload,
  hoursProblem,
  hoursShort,
  WorkHoursCard,
  type HoursDraft,
} from "./work-hours-card";
import card from "./lead-split.module.css";
import styles from "./rules.module.css";

/**
 * Settings → Lead rules. One page, not two rows of tabs (round-2 board 3,
 * option C, 20 Nov 2026): the split, the move after work minutes, the hours
 * and the sellers' switch, then the rules for some leads and each seller's own
 * rules, one tap down. No title of its own: the settings frame says Lead rules
 * (owner, bug 190, 6 Nov 2026).
 *
 * v1.93 (22 Nov 2026, "Yes, build them"): every change is a draft and the
 * page has ONE solid deep-green Save, shown only when something changed. It
 * saves the split on the newest routing revision, then the team settings and
 * the work hours on the team's revision (each refused by the server when
 * stale). From a wide laptop the right side is a live preview of the rules.
 */
export function OrganisationRules() {
  const desk = useDesk();
  const split = useLeadSplit();
  const rules = useTeamRules();
  const [saving, setSaving] = useState(false);
  const limits = useMessageLimits();
  const dirty = split.changed || rules.changed || limits.changed;
  const problem = !split.valid
    ? "The shares add up to 100 % to save."
    : rules.problem;

  const save = async () => {
    if (saving || problem) return;
    setSaving(true);
    try {
      const splitSaved = await split.save();
      // The team's settings, their hours and the message limits share one
      // revision: each save goes on the one the save before it returned.
      const rulesSaved = await rules.save();
      if (typeof rulesSaved === "number") limits.adoptRevision(rulesSaved);
      const limitsSaved =
        rulesSaved === false
          ? false
          : await limits.save(
              typeof rulesSaved === "number" ? rulesSaved : undefined,
            );
      if (typeof limitsSaved === "number") rules.adoptRevision(limitsSaved);
      if (splitSaved && rulesSaved !== false && limitsSaved !== false)
        notify({
          id: "org-rules",
          tone: "success",
          title: "Saved: who gets new leads",
        });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={styles.frame}>
      <div className={styles.page}>
        <div className={styles.main}>
          {desk ? <LeadSplitCard split={split} /> : null}
          <SellerRules rules={rules} limits={limits} split={split} />
        </div>
        <aside
          className={styles.rail}
          data-dirty={dirty ? "" : undefined}
          aria-label="Live preview"
        >
          <section className={styles.preview} aria-labelledby="preview-title">
            <h3 id="preview-title" className={card.title}>
              Live preview
            </h3>
            <p className={styles.previewLead}>
              {split.turns.length ? (
                <>
                  <strong>The next 5 leads go to:</strong>
                  <span>{split.turns.join(", ")}</span>
                </>
              ) : (
                <>
                  <strong>New leads go to:</strong>
                  <span>Whoever is free with the fewest open leads</span>
                </>
              )}
            </p>
            {split.turns.length ? (
              <p className={styles.previewTen}>
                Out of every 10: {perTen(split.parts)}
              </p>
            ) : null}
            {rules.team ? (
              <dl className={styles.facts}>
                <div>
                  <dt>Untouched leads</dt>
                  <dd>
                    {rules.auto
                      ? `Move after ${rules.minutes} ${rules.hours.set ? "work " : ""}min`
                      : "Stay with their seller"}
                  </dd>
                </div>
                <div>
                  <dt>Work hours</dt>
                  <dd>
                    {rules.hours.set && rules.hours.days.length
                      ? `${dayWords(rules.hours.days)} · ${clock(rules.hours.start)}–${clock(rules.hours.end)}`
                      : "Not set"}
                  </dd>
                </div>
                <div>
                  <dt>Sellers can give leads</dt>
                  <dd>{rules.giving ? "Yes, with a reason" : "No"}</dd>
                </div>
                {limits.draft ? (
                  <div>
                    <dt>Messages to one lead</dt>
                    <dd>{limitsWords(limits.draft)}</dd>
                  </div>
                ) : null}
              </dl>
            ) : null}
          </section>
          {dirty ? (
            <div className={styles.save} role="region" aria-label="Save rules">
              <p className={styles.saveWords}>
                <strong>Unsaved changes</strong>
                <span data-problem={problem ? "" : undefined}>
                  {problem ?? "New leads follow them once saved."}
                </span>
              </p>
              <div className={styles.saveActions}>
                <button
                  data-sx-feature="org_setup_rules_undo"
                  type="button"
                  className={styles.quiet}
                  disabled={saving}
                  onClick={() => {
                    split.discard();
                    rules.discard();
                    limits.discard();
                  }}
                >
                  Undo
                </button>
                <button
                  type="button"
                  className={family.primary}
                  disabled={saving || !!problem}
                  data-sx-feature="lead_rules_saved"
                  onClick={() => void save()}
                >
                  {saving ? "Saving…" : "Save rules"}
                </button>
              </div>
            </div>
          ) : null}
        </aside>
      </div>
    </div>
  );
}

type TeamRules = ReturnType<typeof useTeamRules>;

/** The part of this page a link asked for (`?part=hours`), or null. */
const askedPart = () =>
  typeof window === "undefined"
    ? null
    : new URLSearchParams(window.location.search).get("part");

/** The team's lead settings and work hours as drafts over what is saved. */
function useTeamRules() {
  const [team, setTeam] = useState<Team | null>(null);
  const [callAi, setCallAi] = useState<CallAiSettings | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [auto, setAuto] = useState(false);
  const [minutes, setMinutes] = useState(10);
  const [giving, setGiving] = useState(false);
  const [hours, setHours] = useState<HoursDraft>(hoursDraft(null));
  const lock = useRef(false);

  const reset = (next: Team) => {
    setAuto(next.settings.auto_reassign);
    setMinutes(next.settings.reassign_minutes);
    setGiving(!!next.settings.sellers_reassign);
    setHours(hoursDraft(next.settings.work_hours));
  };

  useEffect(() => {
    const control = new AbortController();
    readTeam(control.signal).then(
      (next) => {
        if (control.signal.aborted) return;
        setTeam(next);
        reset(next);
        // "Set hours" was tapped: the usual hours are filled in, ready to save.
        if (askedPart() === "hours" && !next.settings.work_hours?.days?.length)
          setHours({ ...hoursDraft(null), set: true });
        setFailed(false);
      },
      () => {
        if (!control.signal.aborted) setFailed(true);
      },
    );
    readCallAi(control.signal).then(setCallAi, () => {});
    return () => control.abort();
  }, [attempt]);

  const saved = team?.settings;
  const settingsChanged =
    !!saved &&
    (auto !== saved.auto_reassign ||
      minutes !== saved.reassign_minutes ||
      giving !== !!saved.sellers_reassign);
  const workChanged = !!saved && hoursChanged(hours, saved.work_hours);
  const minutesOk =
    Number.isInteger(minutes) && minutes >= 5 && minutes <= 1440;
  const problem = !minutesOk
    ? "Pick a wait between 5 and 1440 minutes."
    : hoursProblem(hours);

  /**
   * Settings first, then the hours on the revision that save returned. The
   * revision after (a number) when something was saved, true when nothing
   * needed it, false when a save failed.
   */
  const save = async (): Promise<number | boolean> => {
    if (!team || !(settingsChanged || workChanged)) return true;
    if (lock.current || problem) return false;
    lock.current = true;
    setBusy(true);
    let current = team;
    try {
      if (settingsChanged) {
        current = await saveSettings(current.settings.revision, {
          auto_reassign: auto,
          reassign_minutes: minutes,
          ...(giving === !!current.settings.sellers_reassign
            ? {}
            : { sellers_reassign: giving }),
        });
        setTeam(current);
      }
      if (workChanged) {
        current = await saveWorkHours(
          current.settings.revision,
          hoursPayload(hours, current.settings.work_hours),
        );
        setTeam(current);
      }
      reset(current);
      return current.settings.revision;
    } catch (reason) {
      notify({
        id: "org-rules",
        tone: "error",
        title: "Rules were not saved",
        message:
          reason instanceof LeadsError || reason instanceof Error
            ? reason.message
            : "Try again.",
      });
      return false;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };

  return {
    team,
    setTeam,
    callAi,
    setCallAi,
    failed,
    retry: () => setAttempt((value) => value + 1),
    busy,
    auto,
    setAuto,
    minutes,
    setMinutes,
    giving,
    setGiving,
    hours,
    setHours,
    changed: settingsChanged || workChanged,
    problem,
    save,
    discard: () => {
      if (team) reset(team);
    },
    /** The message limits were saved: the same revision moved on. */
    adoptRevision: (revision: number) =>
      setTeam((now) =>
        now ? { ...now, settings: { ...now.settings, revision } } : now,
      ),
  };
}

function SellerRules({
  rules,
  limits,
  split,
}: {
  rules: TeamRules;
  limits: MessageLimitsState;
  split: LeadSplitState;
}) {
  const { team, busy } = rules;
  const desk = useDesk();
  const canEdit = useCanEditTeam();
  // Outside senders are the owners' and admins' (org.manage).
  const ownsSenders = useCanHere()("org.manage") === true;
  const [editing, setEditing] = useState<RepView | null>(null);
  const [round, setRound] = useState(0);
  const [advanced, setAdvanced] = useState(false);
  const [routingOpen, setRoutingOpen] = useState(false);

  if (!team)
    return rules.failed ? (
      <button
        data-sx-feature="org_setup_rules_try_loading_rules_again"
        type="button"
        className={card.retry}
        onClick={rules.retry}
      >
        Try loading rules again
      </button>
    ) : desk ? (
      <div aria-busy="true" aria-label="Loading seller rules">
        <Skeleton height={240} />
      </div>
    ) : (
      <PhoneRowsGhost rows={[4, 3, 3]} label="Loading seller rules" />
    );

  const workHoursSet = !!team.settings.work_hours?.days?.length;
  const people = (
    <>
      {team.reps.length ? (
        <ul className={family.plainList}>
          {team.reps.map((rep) => (
            <li key={rep.person_id}>
              <button
                data-sx-feature="org_setup_rules_editing"
                type="button"
                className={family.row}
                onClick={() => {
                  setEditing(rep);
                  setRound((value) => value + 1);
                }}
              >
                <Face id={rep.person_id} name={rep.name} />
                <span className={family.rowText}>
                  <span className={family.rowTitle}>
                    <PersonDisplayName name={rep.name} />
                  </span>
                  <span className={family.rowSub}>
                    {rep.on_leave
                      ? "On leave"
                      : rep.available
                        ? "Taking leads"
                        : "Not taking leads"}{" "}
                    ·{" "}
                    {rep.max_open == null
                      ? "No limit"
                      : `up to ${rep.max_open} open leads`}
                  </span>
                </span>
                <ChevronRight className={family.chevron} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className={card.sub}>
          Invite a seller from Team to set their lead rules.
        </p>
      )}
      <SellerSheet
        key={round}
        rep={editing}
        callAi={rules.callAi}
        onClose={() => setEditing(null)}
        onSaved={rules.setTeam}
        onCallAiSaved={rules.setCallAi}
      />
    </>
  );

  const senders = ownsSenders ? (
    <MessageSenders
      people={team.reps.map((rep) => ({
        id: rep.person_id,
        name: rep.name,
      }))}
    />
  ) : null;

  if (!desk) {
    const { draft } = limits;
    // Saved at once, on the revision the page's own drafts go on next.
    const saved = (next: Team) => {
      rules.setTeam(next);
      limits.adoptRevision(next.settings.revision);
    };
    return (
      <>
        <PhoneRows name="New leads">
          <LeadSplitRows split={split} />
          <PhoneFold
            icon={Repeat2}
            tone="leads"
            title="Move untouched leads"
            control={
              <OnOff
                label="Move untouched leads"
                on={rules.auto}
                disabled={busy}
                feature="lead_rules_move_switch"
                onChange={rules.setAuto}
              />
            }
            open={rules.auto}
          >
            <MoveWait rules={rules} workHoursSet={workHoursSet} />
            {team.settings.auto_reassign ? <CheckNow /> : null}
          </PhoneFold>
          {/* Sellers give their own leads to a colleague, with a reason
              (owner, Wise Life, 19 Nov 2026); owners and admins always can. */}
          <PhoneFold
            icon={ArrowLeftRight}
            tone="leads"
            title="Sellers can give leads"
            control={
              <OnOff
                label="Sellers can give leads to a colleague"
                on={rules.giving}
                disabled={busy}
                feature="lead_rules_give_switch"
                onChange={rules.setGiving}
              />
            }
          />
        </PhoneRows>
        <PermissionPanel />
        <PhoneRows name="Hours and messages">
          <PhoneFold
            icon={Clock}
            title="Work hours"
            value={hoursShort(rules.hours)}
            wants={!!hoursProblem(rules.hours)}
            startsOpen={askedPart() === "hours"}
          >
            <WorkHoursCard
              draft={rules.hours}
              current={team.settings.work_hours}
              disabled={busy}
              onChange={rules.setHours}
            />
          </PhoneFold>
          <PhoneFold
            icon={MessageCircle}
            title="Messages per lead"
            value={
              draft
                ? draft.enabled
                  ? `${draft.per_day} a day`
                  : "No limit"
                : null
            }
          >
            <MessageLimitsCard limits={limits} />
          </PhoneFold>
          {senders ? (
            <PhoneFold icon={Bot} title="Tools that message leads">
              {senders}
            </PhoneFold>
          ) : null}
        </PhoneRows>
        <PhoneRows name="Each seller">
          <PhoneFold
            icon={UsersRound}
            tone="company"
            title="Sellers' areas and limits"
            value={String(team.reps.length)}
          >
            <div className={styles.sellerScope}>{people}</div>
          </PhoneFold>
          <PhoneFold
            icon={Signpost}
            tone="company"
            title="Rules for some leads"
          >
            <div className={styles.routing}>
              <RoutingRules />
            </div>
          </PhoneFold>
          <PhoneFold icon={AlarmClock} tone="company" title="Response ladder">
            <ResponseLadderPanel readOnly={!canEdit} />
          </PhoneFold>
          <PhoneFold
            icon={SlidersHorizontal}
            tone="company"
            title="Limits and phone numbers"
          >
            <ListsPanel
              key={`lists-${team.settings.revision}`}
              readOnly={!canEdit}
              team={team}
              onSaved={saved}
            />
          </PhoneFold>
          {team.settings.strict_language === undefined ? null : (
            <LanguageRow team={team} onSaved={saved} readOnly={!canEdit} />
          )}
        </PhoneRows>
      </>
    );
  }

  return (
    <>
      <section className={card.card} aria-labelledby="move-title">
        <div className={card.head}>
          <h3 id="move-title" className={card.title}>
            Move untouched leads
          </h3>
          <OnOff
            label="Move untouched leads"
            on={rules.auto}
            disabled={busy}
            feature="lead_rules_move_switch"
            onChange={rules.setAuto}
          />
        </div>
        <p className={card.sub}>
          A lead with no call goes to the next seller
          {workHoursSet ? ", counting work hours only" : ""}.
        </p>
        <MoveWait rules={rules} workHoursSet={workHoursSet} />
      </section>
      <PermissionPanel desk />
      <WorkHoursCard
        draft={rules.hours}
        current={team.settings.work_hours}
        disabled={busy}
        asked={askedPart() === "hours"}
        onChange={rules.setHours}
      />
      {/* Sellers give their own leads to a colleague, with a reason (owner,
          Wise Life, 19 Nov 2026); owners and admins always can. */}
      <section className={card.card} aria-labelledby="give-title">
        <div className={card.head}>
          <h3 id="give-title" className={card.title}>
            Sellers can give leads to a colleague
          </h3>
          <OnOff
            label="Sellers can give leads to a colleague"
            on={rules.giving}
            disabled={busy}
            feature="lead_rules_give_switch"
            onChange={rules.setGiving}
          />
        </div>
        <p className={card.sub}>They say why. Owners and admins always can.</p>
      </section>
      <MessageLimitsCard limits={limits} />
      {senders}
      <section className={styles.more} aria-label="More lead rules">
        <More
          icon={<Signpost aria-hidden="true" />}
          title="Rules for some leads"
          sub="A source, a city or a language goes to the right seller first"
          onToggle={setRoutingOpen}
        >
          {routingOpen ? (
            <div className={styles.routing}>
              <RoutingRules />
            </div>
          ) : null}
        </More>
        <More
          icon={<UsersRound aria-hidden="true" />}
          title="Each seller's areas and limits"
          sub={`${team.reps.length} ${team.reps.length === 1 ? "seller" : "sellers"} · areas, languages, products, most open leads`}
        >
          <div className={styles.sellerScope}>{people}</div>
        </More>
        <More
          icon={<SlidersHorizontal aria-hidden="true" />}
          title="More lead rules"
          sub="Who takes new leads, lists and languages"
          onToggle={setAdvanced}
        >
          {advanced ? (
            <TeamView
              rulesOnly
              onChanged={() => undefined}
              onOpen={() => undefined}
            />
          ) : null}
        </More>
      </section>
    </>
  );
}

/** Languages as a must, not a wish: one switch, saved at once. */
function LanguageRow({
  team,
  onSaved,
  readOnly,
}: {
  team: Team;
  onSaved: (team: Team) => void;
  readOnly: boolean;
}) {
  const { strict, busy, note, save } = useStrictLanguage(team, onSaved);
  return (
    <PhoneFold
      icon={Languages}
      tone="company"
      title={note ?? "Match lead's language"}
      wants={!!note}
      control={
        <OnOff
          feature="org_setup_rules_language_only"
          label="Only sellers who speak the lead's language"
          on={strict}
          disabled={busy || readOnly}
          onChange={(on) => void save(on)}
        />
      }
    />
  );
}

/** Moves what is waiting too long now, instead of at the next check. */
function CheckNow() {
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const { moved } = await runSweep();
      notify({
        id: "org-rules",
        tone: "success",
        title: moved
          ? `Moved ${moved} ${moved === 1 ? "lead" : "leads"} nobody called in time`
          : "Nothing to move",
      });
    } catch (reason) {
      notify({
        id: "org-rules",
        tone: "error",
        title: "Not checked",
        message: reason instanceof LeadsError ? reason.message : "Try again.",
      });
    } finally {
      setBusy(false);
    }
  };
  return (
    <button
      data-sx-feature="org_setup_rules_check_now"
      type="button"
      className={styles.checkNow}
      disabled={busy}
      onClick={() => void run()}
    >
      <RefreshCw size={16} aria-hidden="true" />
      Check now
    </button>
  );
}

/** "After [− 10 +] work minutes". */
function MoveWait({
  rules,
  workHoursSet,
}: {
  rules: TeamRules;
  workHoursSet: boolean;
}) {
  const desk = useDesk();
  const stepper = (
    <span className={styles.stepper}>
      <button
        data-sx-feature="org_setup_rules_wait_five_minutes_less"
        type="button"
        aria-label="Wait five minutes less"
        disabled={rules.busy || rules.minutes <= 5}
        onClick={() => rules.setMinutes(Math.max(5, rules.minutes - 5))}
      >
        <Minus size={18} aria-hidden="true" />
      </button>
      <input
        data-sx-feature="org_setup_rules_wait_in_minutes"
        aria-label="Wait in minutes"
        type="number"
        inputMode="numeric"
        min={5}
        max={1440}
        step={5}
        value={rules.minutes}
        disabled={rules.busy}
        onChange={(event) => rules.setMinutes(Number(event.target.value))}
      />
      <button
        data-sx-feature="org_setup_rules_wait_five_minutes_more"
        type="button"
        aria-label="Wait five minutes more"
        disabled={rules.busy || rules.minutes >= 1440}
        onClick={() => rules.setMinutes(Math.min(1440, rules.minutes + 5))}
      >
        <Plus size={18} aria-hidden="true" />
      </button>
    </span>
  );
  if (!desk)
    return (
      <PhoneLine title={workHoursSet ? "Work minutes" : "Minutes"}>
        {stepper}
      </PhoneLine>
    );
  return (
    <div className={styles.wait} data-off={rules.auto ? undefined : ""}>
      <span>After</span>
      {stepper}
      <span>{workHoursSet ? "work minutes" : "minutes"}</span>
    </div>
  );
}

/** A white chevron row that opens in place. */
function More({
  icon,
  title,
  sub,
  onToggle,
  children,
}: {
  icon: ReactNode;
  title: string;
  sub: string;
  onToggle?: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <details
      className={styles.moreItem}
      onToggle={(event) => onToggle?.(event.currentTarget.open)}
    >
      <summary data-sx-feature="org_setup_rules_expand">
        <span className={family.tile}>{icon}</span>
        <span className={family.rowText}>
          <span className={styles.moreTitle}>{title}</span>
          <span className={family.rowSub} data-wrap="">
            {sub}
          </span>
        </span>
        <ChevronRight className={styles.chevron} aria-hidden="true" />
      </summary>
      <div className={styles.moreBody}>{children}</div>
    </details>
  );
}
