"use client";

/**
 * Settings → AI on calls: the organisation's default level for every seller's
 * recorded calls, who has their own, and whether calls under a minute get a
 * report. Owners and admins choose; everyone else sees what applies to their
 * calls. Errors are corner cards.
 */

import {
  CircleOff,
  FileText,
  Sparkles,
  Timer,
  Users,
  WandSparkles,
  type LucideIcon,
} from "lucide-react";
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
import { OnOff } from "../organisation/setup/on-off";
import { Say } from "../settings/family";
import { trackControlChange } from "../telemetry-controls";
import { haptic, tick } from "../ui/haptics";
import { Button, Empty } from "../ui/kit";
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

/** What the level does to calls, said as one sentence. */
const LEVEL_SAYS: Record<CallAiLevel, string> = {
  off: "No AI reads your calls",
  data_only: "AI writes down what was said",
  auto: "AI picks how much to read",
  full: "Calls get a full report",
};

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

  return (
    <PhoneFold
      icon={Timer}
      tone="calls"
      title={label}
      sub={
        <span id={noteId}>
          Recordings are still kept.
          {on
            ? null
            : " Transcript and lead details stay; Get full report on tap."}
        </span>
      }
      control={
        <OnOff
          feature="call_ai_short_calls"
          label={label}
          describedBy={noteId}
          managed
          on={on}
          busy={pending !== null}
          onChange={() => void flip()}
        />
      }
    />
  );
}

export function CallAiSettingsSection() {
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
    return <PhoneRowsGhost rows={[1, 4, 1]} label="Loading AI on calls" />;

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
  // What happens to calls now, the levels as rows, the sellers who have their
  // own, and Save only once something is picked (owner, 18 Dec 2026).
  return (
    <div className={styles.stack}>
      {settings.can_edit ? (
        <Say sub="A change counts from the next call">
          {LEVEL_SAYS[settings.default]}
        </Say>
      ) : (
        <Say
          sub={
            settings.you.source === "person"
              ? "Set for you by your owner or admin"
              : "The same for everyone here"
          }
        >
          {LEVEL_SAYS[settings.you.level]}
        </Say>
      )}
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
                <Initials name={person.name} id={person.person_id} size={38} />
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
              href="/settings/team"
            />
          ) : null}
        </PhoneRows>
      ) : null}
    </div>
  );
}
