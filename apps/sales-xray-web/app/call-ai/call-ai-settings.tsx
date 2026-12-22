"use client";

/**
 * Settings → AI on calls: the organisation's default level for every seller's
 * recorded calls, who has their own, and whether calls under a minute get a
 * report. Owners and admins choose; everyone else sees what applies to their
 * calls. Errors are corner cards.
 */

import {
  ChevronRight,
  CircleOff,
  FileText,
  Sparkles,
  Timer,
  Users,
  WandSparkles,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useState } from "react";

import { notify } from "../notice-center";
import { Initials } from "../organisation/family";
import {
  PhoneChoice,
  PhoneFold,
  PhoneLink,
  PhoneRows,
  PhoneRowsGhost,
} from "../settings/phone-rows";
import { useDesk } from "../ui/desk";
import { trackControlChange } from "../telemetry-controls";
import { haptic, tick } from "../ui/haptics";
import { Badge, Button, Empty, Panel, Skeleton } from "../ui/kit";
import switchStyles from "../ui/state-switch.module.css";
import {
  CallAiError,
  LEVEL_NAMES,
  readCallAi,
  saveCallAiDefault,
  saveShortCalls,
  type CallAiLevel,
  type CallAiSettings,
  type ShortCalls,
} from "./call-ai-client";
import styles from "./call-ai.module.css";

/** Each level's mark, so the four rows read at a glance. */
const LEVEL_ICON: Record<CallAiLevel, LucideIcon> = {
  off: CircleOff,
  data_only: FileText,
  auto: WandSparkles,
  full: Sparkles,
};

/** One short line per level (v1.96 device polish: two to four lines of
 *  small grey words each read as a wall on a phone); the server's longer
 *  words stay as the row's tooltip. */
export const LEVEL_LINE: Record<CallAiLevel, string> = {
  off: "No AI reads calls",
  data_only: "Transcript and lead facts",
  auto: "Sales XRay picks per call",
  full: "Report and coaching",
};

/**
 * One choice per level as rows of one grouped list (owner, 29 Oct 2026: calm
 * and clean like Insights): its mark, name and plain words, a check on the
 * chosen one. The radio stays the control, so keys and screen readers work.
 */
export function LevelChoices({
  settings,
  value,
  onChange,
  disabled,
  name,
}: {
  settings: CallAiSettings;
  value: CallAiLevel;
  onChange: (level: CallAiLevel) => void;
  disabled?: boolean;
  name: string;
}) {
  return (
    <div className={styles.choices} role="radiogroup" aria-label={name}>
      {settings.levels.map((level) => (
        <label
          key={level.id}
          className={styles.choice}
          data-checked={level.id === value ? "" : undefined}
          title={level.hint}
        >
          <input
            data-sx-feature="call_ai_settings_id"
            type="radio"
            name={name}
            value={level.id}
            checked={level.id === value}
            disabled={disabled}
            onChange={() => onChange(level.id)}
          />
          <LevelMark level={level.id} />
          <span className={styles.choiceText}>
            <strong>{level.name}</strong>
            <small>{LEVEL_LINE[level.id]}</small>
          </span>
        </label>
      ))}
    </div>
  );
}

function LevelMark({ level }: { level: CallAiLevel }) {
  const Icon = LEVEL_ICON[level];
  return (
    <span className={styles.mark} data-level={level} aria-hidden="true">
      <Icon size={18} />
    </span>
  );
}

/**
 * Report for calls under a minute (Dipak, 20 Dec 2026): on is a full report
 * (`report`, the default), off holds them (`hold`). It saves on the tap with
 * the settings' revision; the knob moves at once and goes back if the save
 * fails. The words under it grow downward only, so the knob never moves.
 */
function ShortCallsSwitch({
  settings,
  onSaved,
}: {
  settings: CallAiSettings;
  onSaved: (next: CallAiSettings) => void;
}) {
  const [pending, setPending] = useState<ShortCalls | null>(null);
  const noteId = useId();
  const desk = useDesk();
  const on = (pending ?? settings.short_calls) === "report";
  const label = "Report for calls under a minute";

  const flip = async () => {
    // A tap while the last one saves changes nothing.
    if (pending !== null) return;
    tick();
    const next: ShortCalls = on ? "hold" : "report";
    setPending(next);
    try {
      const saved = await saveShortCalls(settings.revision, next);
      onSaved(saved);
      haptic("success");
      trackControlChange(
        "call_ai_short_calls",
        "toggle",
        next === "report" ? "on" : "off",
      );
      notify({
        id: "call-ai-short-calls",
        tone: "success",
        title: "Saved",
        message:
          saved.short_calls === "report"
            ? "New calls under a minute get the full report."
            : "New calls under a minute keep the transcript and lead details.",
      });
    } catch (reason) {
      haptic("error");
      notify({
        id: "call-ai-short-calls",
        tone: "error",
        title: "Not saved",
        message:
          reason instanceof CallAiError
            ? reason.message
            : "Not saved. Try again.",
      });
    } finally {
      setPending(null);
    }
  };

  const note = (
    <span id={noteId}>
      Recordings are still kept.
      {on ? null : " Transcript and lead details stay; Get full report on tap."}
    </span>
  );
  const knob = (
    <button
      data-sx-feature="call_ai_short_calls"
      data-sx-kind="managed"
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      aria-describedby={noteId}
      aria-busy={pending !== null || undefined}
      className={switchStyles.switch}
      onClick={() => void flip()}
    >
      <span aria-hidden="true" />
    </button>
  );
  // On a phone a row like the levels over it.
  if (!desk)
    return (
      <PhoneFold
        icon={Timer}
        tone="calls"
        title={label}
        sub={note}
        control={knob}
      />
    );
  return (
    <div className={styles.short} data-on={on ? "" : undefined}>
      <span className={styles.mark} aria-hidden="true">
        <Timer size={18} />
      </span>
      <span className={styles.shortText}>
        <strong>{label}</strong>
        <small>{note}</small>
      </span>
      {knob}
    </div>
  );
}

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");

export function CallAiSettingsSection() {
  const desk = useDesk();
  const [settings, setSettings] = useState<CallAiSettings | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [choice, setChoice] = useState<CallAiLevel | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    readCallAi(controller.signal)
      .then(setSettings)
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        setFailed(
          reason instanceof CallAiError
            ? reason.message
            : "AI on calls didn't load.",
        );
      });
    return () => controller.abort();
  }, []);

  if (failed)
    return (
      <Empty icon={Sparkles} title="AI on calls didn't load" text={failed} />
    );
  if (!settings)
    return !desk ? (
      <PhoneRowsGhost rows={[4, 1]} label="Loading AI on calls" />
    ) : (
      <div aria-busy="true" aria-label="Loading AI on calls">
        <Skeleton height={320} />
      </div>
    );

  const selected = choice ?? settings.default;
  const save = async () => {
    setSaving(true);
    try {
      const next = await saveCallAiDefault(settings.revision, selected);
      setSettings(next);
      setChoice(null);
      notify({
        id: "call-ai-default",
        tone: "success",
        title: "Saved",
        message: `New calls now run on ${LEVEL_NAMES[next.default]}.`,
      });
    } catch (reason) {
      notify({
        id: "call-ai-default",
        tone: "error",
        title: "Not saved",
        message:
          reason instanceof CallAiError
            ? reason.message
            : "Not saved. Try again.",
      });
    } finally {
      setSaving(false);
    }
  };

  const actions = (
    <div className={styles.actions}>
      {choice !== null && choice !== settings.default ? (
        <Button
          data-sx-feature="call_ai_settings_cancel"
          variant="ghost"
          disabled={saving}
          onClick={() => setChoice(null)}
        >
          Cancel
        </Button>
      ) : null}
      <Button
        data-sx-feature="call_ai_settings_save"
        variant="primary"
        disabled={saving || selected === settings.default}
        onClick={() => void save()}
      >
        {saving ? "Saving…" : "Save default"}
      </Button>
    </div>
  );
  // A phone: the levels as rows, the sellers who have their own, and Save only
  // once something is picked (owner, 18 Dec 2026).
  if (!desk)
    return (
      <div className={styles.stack}>
        {settings.can_edit ? (
          <PhoneRows name="How much AI reads each call">
            {settings.levels.map((level) => (
              <PhoneChoice
                feature="call_ai_settings_id"
                key={level.id}
                icon={LEVEL_ICON[level.id]}
                tone={level.id === "off" ? "me" : "calls"}
                title={level.name}
                sub={LEVEL_LINE[level.id]}
                picked={level.id === selected}
                disabled={saving}
                onPick={() => setChoice(level.id)}
              />
            ))}
          </PhoneRows>
        ) : (
          <PhoneRows name="AI on your calls">
            <PhoneLink
              icon={LEVEL_ICON[settings.you.level]}
              tone="calls"
              title={LEVEL_NAMES[settings.you.level]}
              sub={LEVEL_LINE[settings.you.level]}
            />
          </PhoneRows>
        )}
        {settings.can_edit && selected !== settings.default ? actions : null}
        {settings.can_edit ? (
          <PhoneRows name="Short calls">
            <ShortCallsSwitch settings={settings} onSaved={setSettings} />
          </PhoneRows>
        ) : null}
        {settings.people.length || settings.can_edit ? (
          <PhoneRows
            label={settings.people.length ? "Their own level" : undefined}
            name="One seller's level"
          >
            {settings.people.map((person) => (
              <PhoneLink
                key={person.person_id}
                face={
                  <Initials
                    name={person.name}
                    id={person.person_id}
                    size={38}
                  />
                }
                title={person.name}
                value={LEVEL_NAMES[person.level]}
              />
            ))}
            {settings.can_edit ? (
              <PhoneLink
                icon={Users}
                tone="company"
                title="One seller's level"
                href="/organisation?tab=team"
              />
            ) : null}
          </PhoneRows>
        ) : null}
      </div>
    );

  return (
    <div className={styles.stack}>
      {/* The page's own title says what this is; the card says for whom. */}
      <Panel
        title={settings.can_edit ? "For everyone" : "For you"}
        sub={`Default: ${LEVEL_NAMES[settings.default]}`}
      >
        <div className={styles.body}>
          <p className={styles.lead}>
            Calls are always saved on their lead. A change counts from the next
            call.
          </p>
          {settings.can_edit ? (
            <>
              <LevelChoices
                settings={settings}
                value={selected}
                onChange={setChoice}
                disabled={saving}
                name="Organisation default"
              />
              {actions}
            </>
          ) : (
            <p className={styles.yours}>
              <LevelMark level={settings.you.level} />
              <span>
                Your calls: <strong>{LEVEL_NAMES[settings.you.level]}</strong>
                <small>
                  {settings.you.source === "person"
                    ? "Set for you by an owner or admin."
                    : "Your organisation's default."}
                </small>
              </span>
            </p>
          )}
        </div>
        {/* Owners and admins only, as the levels above; the server refuses
            anyone else. */}
        {settings.can_edit ? (
          <ShortCallsSwitch settings={settings} onSaved={setSettings} />
        ) : null}
      </Panel>

      <Panel
        title="Sellers with their own level"
        sub={`${settings.people.length}`}
      >
        {settings.people.length ? (
          <ul className={styles.people}>
            {settings.people.map((person) => (
              <li key={person.person_id}>
                <span className={styles.who}>
                  <i aria-hidden="true">{initials(person.name)}</i>
                  <span>{person.name}</span>
                </span>
                <Badge tone={person.level === "full" ? "good" : "neutral"}>
                  {LEVEL_NAMES[person.level]}
                </Badge>
              </li>
            ))}
          </ul>
        ) : (
          <p className={styles.empty}>
            <Users size={16} aria-hidden="true" /> Everyone follows the default.
          </p>
        )}
        {settings.can_edit ? (
          // A seller's own level is on their page, under Settings (Dipak's
          // walk, ph1-24, 1 Nov 2026: the old way landed on Match leads).
          <Link
            data-sx-feature="call_ai_settings_foot"
            href="/organisation?tab=team"
            className={styles.foot}
          >
            <span>
              Set one seller&apos;s level
              <small>On their own page in Team</small>
            </span>
            <ChevronRight size={18} aria-hidden="true" />
          </Link>
        ) : null}
      </Panel>
    </div>
  );
}
