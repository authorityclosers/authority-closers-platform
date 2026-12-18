"use client";

/**
 * Settings → Privacy (owner, 24 Oct 2026, telemetry option B: on by default,
 * a per-person opt-out, and owners and admins can turn it off for the
 * workspace). Usage analytics, in the words of the privacy page's notice; the
 * switches save to /v1/telemetry/preferences (an audit record each time). Then
 * "Analyse my calls automatically", the seller's standing consent (owner,
 * 26 Oct 2026; auto-analysis-panel.tsx).
 */
import { Activity, Building2, FileText, FlaskConical } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";

import { tellPhoneTelemetry } from "../leads/native-phone";
import { telemetry } from "../telemetry";
import { useDesk } from "../ui/desk";
import { Panel, Skeleton } from "../ui/kit";
import { StateSwitch } from "../ui/state-switch";
import { AutoAnalysisPanel } from "./auto-analysis-panel";
import {
  PhoneFold,
  PhoneLink,
  PhoneRows,
  PhoneRowsGhost,
  PhoneSlot,
} from "./phone-rows";
import styles from "./sections.module.css";

export type AnalyticsPreferences = {
  notice: { version: string; paragraphs: string[] };
  collecting: boolean;
  sandbox: boolean;
  you: { enabled: boolean; changed_at: string | null };
  workspace: {
    enabled: boolean;
    changed_at: string | null;
    can_change: boolean;
  };
};

const PATH = "/v1/telemetry/preferences";

function parse(body: unknown): AnalyticsPreferences {
  const value = body as Partial<AnalyticsPreferences> | null;
  if (
    !value ||
    typeof value.collecting !== "boolean" ||
    !value.notice ||
    !Array.isArray(value.notice.paragraphs) ||
    !value.you ||
    !value.workspace
  )
    throw new Error("Privacy settings could not be read.");
  return value as AnalyticsPreferences;
}

async function answer(response: Response): Promise<AnalyticsPreferences> {
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      detail?: unknown;
    } | null;
    throw new Error(
      typeof body?.detail === "string" ? body.detail : "Not saved. Try again.",
    );
  }
  return parse(await response.json());
}

export async function readPreferences(
  signal?: AbortSignal,
): Promise<AnalyticsPreferences> {
  return answer(
    await fetch(PATH, {
      credentials: "same-origin",
      cache: "no-store",
      headers: { accept: "application/json" },
      signal,
    }),
  );
}

export async function savePreference(
  scope: "you" | "workspace",
  enabled: boolean,
): Promise<AnalyticsPreferences> {
  const saved = await answer(
    await fetch(`${PATH}/${scope}`, {
      method: "PUT",
      credentials: "same-origin",
      cache: "no-store",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
      },
      body: JSON.stringify({ enabled }),
    }),
  );
  // The page's telemetry asks the server again what it may send, and the
  // phone app (its crash reports too) follows the same switch.
  telemetry.refresh();
  await tellPhoneTelemetry(saved.collecting);
  return saved;
}

type Read =
  | { status: "loading" }
  | { status: "ready"; value: AnalyticsPreferences }
  | { status: "failed"; message: string };

export function PrivacySettings() {
  const desk = useDesk();
  const [read, setRead] = useState<Read>({ status: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    readPreferences(controller.signal)
      .then((value) => setRead({ status: "ready", value }))
      .catch((reason: unknown) => {
        if (!controller.signal.aborted)
          setRead({
            status: "failed",
            message:
              reason instanceof Error ? reason.message : "Couldn't load this.",
          });
      });
    return () => controller.abort();
  }, []);

  const change = (scope: "you" | "workspace") => async (next: boolean) => {
    const value = await savePreference(scope, next);
    setRead({ status: "ready", value });
  };

  if (!desk && read.status === "loading")
    return <PhoneRowsGhost rows={[3]} label="Loading" />;
  if (read.status === "loading")
    return (
      <div className={styles.stack}>
        <Panel title="Usage analytics">
          <Skeleton height={56} />
          <Skeleton height={56} />
        </Panel>
      </div>
    );
  if (read.status === "failed")
    return (
      <div className={styles.stack}>
        <Panel title="Usage analytics">
          <p className={styles.hint}>{read.message}</p>
        </Panel>
      </div>
    );

  const { value } = read;
  const mine = (
    <StateSwitch
      data-sx-feature="settings_privacy_personal_usage"
      icon={<Activity size={18} />}
      label="Help improve Sales XRay"
      meaning="Records which screens and report sections you open, your taps and how fast the app responds for you. Never call content, lead names or numbers."
      onText="On: how you use the app helps make it faster"
      offText="Off: nothing about how you use the app is recorded"
      chipOn="Usage analytics on"
      chipOff="Usage analytics off"
      on={value.you.enabled}
      confirmOff={{
        title: "Stop recording how you use the app?",
        points: [
          "Sales XRay stops recording the screens you open, your taps and how fast the app responds for you.",
          "What was recorded is never used to score you and is deleted after 180 days.",
        ],
        confirm: "Turn off",
        keep: "Keep it on",
      }}
      onChange={change("you")}
    />
  );
  const everyone = (
    <StateSwitch
      data-sx-feature="settings_privacy_workspace_usage"
      icon={<Building2 size={18} />}
      label="Usage analytics for this workspace"
      meaning="On for everyone in this workspace unless they turn it off for themselves."
      onText="On for everyone here who hasn't turned it off"
      offText="Off: nothing is recorded for anyone in this workspace"
      chipOn="Workspace analytics on"
      chipOff="Workspace analytics off"
      on={value.workspace.enabled}
      confirmOff={{
        title: "Turn usage analytics off for everyone here?",
        points: [
          "Nothing about how anyone in this workspace uses the app is recorded from now on.",
          "Each person's own switch stays as they set it.",
        ],
        confirm: "Turn off for everyone",
        keep: "Keep it on",
      }}
      onChange={change("workspace")}
    />
  );
  const words = (
    <>
      {value.notice.paragraphs.map((paragraph) => (
        <p key={paragraph}>{paragraph}</p>
      ))}
      <p>
        <Link
          data-sx-feature="settings_privacy_read_the_privacy_policy"
          href="/privacy"
        >
          Read the privacy policy
        </Link>
      </p>
    </>
  );

  if (!desk)
    return (
      <div className={styles.stack}>
        <PhoneRows name="Usage analytics">
          {value.sandbox ? (
            <PhoneLink
              icon={FlaskConical}
              tone="me"
              title="Nothing is recorded here"
              sub="This is a sandbox workspace"
            />
          ) : (
            <>
              <PhoneSlot>{mine}</PhoneSlot>
              {value.workspace.can_change ? (
                <PhoneSlot>{everyone}</PhoneSlot>
              ) : !value.workspace.enabled ? (
                <PhoneLink
                  icon={Building2}
                  tone="me"
                  title="Off for this workspace"
                  sub="Set by your owner or admin"
                />
              ) : null}
            </>
          )}
          <PhoneFold icon={FileText} tone="me" title="What is recorded">
            <div className={styles.notice}>{words}</div>
          </PhoneFold>
        </PhoneRows>
        <AutoAnalysisPanel />
      </div>
    );

  return (
    <div className={styles.stack}>
      <Panel title="Usage analytics">
        {value.sandbox ? (
          <div className={styles.note}>
            <span className={styles.noteIcon} aria-hidden="true">
              <FlaskConical size={18} />
            </span>
            <span className={styles.noteText}>
              <strong>Nothing is recorded here</strong>
              <span>This is a sandbox workspace.</span>
            </span>
          </div>
        ) : (
          <>
            {mine}
            {value.workspace.can_change ? (
              everyone
            ) : !value.workspace.enabled ? (
              <p className={styles.hint}>
                An owner or admin has turned usage analytics off for this
                workspace, so nothing is recorded here.
              </p>
            ) : null}
          </>
        )}
        {/* The notice's own words, one tap away instead of a wall (owner,
            production reports 148 and 132, 3 Nov 2026). */}
        <details className={styles.hint}>
          <summary data-sx-feature="settings_privacy_what_is_recorded_and">
            What is recorded and how long it is kept
          </summary>
          {words}
        </details>
      </Panel>
      {/* Calls analysed as they arrive, with the seller's own consent. */}
      <AutoAnalysisPanel />
    </div>
  );
}
