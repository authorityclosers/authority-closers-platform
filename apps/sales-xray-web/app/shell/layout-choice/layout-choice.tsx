"use client";

/**
 * Layout: Classic or New, picked like a theme (owner, 11 Dec 2026: "no URL
 * tricks; make the new layout something a normal user can pick; remember it
 * per user; a one-time friendly banner with a way back; the admin sets the
 * company default").
 *
 * - LayoutChoice: the two options with one plain line each, in the You menus
 *   and in Settings beside Look. In a menu, "Back to classic" stays while the
 *   new layout is on.
 * - TeamLayoutSetting: Settings › Company, owners and admins: Classic, New, or
 *   Let each person choose (which shows the invite).
 * - LayoutSync: mounted by the shell; reads the layout once per workspace,
 *   keeps the first-paint cookies in step and shows the one-time invite.
 *
 * Computers only: every part renders nothing and reads nothing below 900 px
 * or while the global kill is on, so the phone never changes. The words never
 * mention the `?ui=` testing aid.
 */
import { controlChoiceValue } from "../../ui/kit";
import { useEffect, useId, useState } from "react";

import { dismissNotice, notify } from "../../notice-center";
import { can } from "../../organisation/roles";
import { trackOnce } from "../../telemetry";
import { Panel } from "../../ui/kit";
import { useWorkspaceAccess } from "../../workspace-access";
import { useDesktopUiState, type DesktopUi } from "../calm/desktop-ui";
import type { Layout, TeamLayout } from "./layout-client";
import {
  answerInviteNotNow,
  chooseLayout,
  loadLayout,
  setTeamLayout,
  useLayoutState,
} from "./layout-store";
import styles from "./layout-choice.module.css";

export const LAYOUT_OPTIONS: readonly {
  id: Layout;
  label: string;
  line: string;
}[] = [
  { id: "classic", label: "Classic", line: "The layout you know." },
  {
    id: "calm",
    label: "New",
    line: "Everything one click away from a labelled menu.",
  },
];

export const TEAM_LAYOUT_OPTIONS: readonly {
  id: TeamLayout;
  label: string;
  line: string;
}[] = [
  {
    id: "classic",
    label: "Classic",
    line: "Everyone starts on the layout they know.",
  },
  { id: "calm", label: "New", line: "Everyone starts on the new layout." },
  {
    id: "choose",
    label: "Let each person choose",
    line: "Classic to start, and each person is asked once to try the new one.",
  },
];

export const LAYOUT_INVITE_ID = "layout-invite";
export const LAYOUT_INVITE_TITLE = "Try the new layout";

export type LayoutHere = Readonly<{
  /** A computer (900 px and wider), signed in, in a workspace, not killed. */
  shown: boolean;
  tenantId: string | null;
  organisation: boolean;
  /** Owners and admins set the company default. */
  manages: boolean;
  /** The layout this computer shows now. */
  current: DesktopUi;
}>;

/** Where the layout can be picked, and what it is now. */
export function useLayoutHere(): LayoutHere {
  const access = useWorkspaceAccess();
  const { enabled, wide, current } = useDesktopUiState();
  const tenantId =
    access?.authenticated === true ? (access.context?.tenantId ?? null) : null;
  const here = access?.workspaces?.find(
    (workspace) => workspace.tenant_id === tenantId,
  );
  const organisation = here?.kind === "organisation";
  return {
    shown: enabled && wide && Boolean(tenantId && here),
    tenantId,
    organisation,
    manages: organisation && can(here?.role, "org.manage"),
    current,
  };
}

/** Read the layout for this workspace once it can be shown. */
function useLoadLayout(here: LayoutHere) {
  const { shown, tenantId, organisation } = here;
  useEffect(() => {
    if (shown && tenantId) void loadLayout(tenantId, organisation);
  }, [shown, tenantId, organisation]);
}

/**
 * Classic or New, each with one plain line. `menu`: a You menu (with "Back to
 * classic" while the new layout is on); `settings`: a Settings row.
 */
export function LayoutChoice({
  variant,
  as: Tag = "div",
  onPicked,
}: {
  variant: "menu" | "settings";
  as?: "div" | "li";
  /** After a pick: a menu closes, as the rail under it changes. */
  onPicked?: () => void;
}) {
  const here = useLayoutHere();
  const labelId = useId();
  useLoadLayout(here);
  if (!here.shown) return null;
  const pick = (ui: Layout) => {
    if (ui !== here.current) void chooseLayout(ui);
    onPicked?.();
  };
  return (
    <Tag className={styles.choice} data-variant={variant}>
      <div className={styles.head}>
        <span id={labelId} className={styles.label}>
          Layout
        </span>
        {variant === "menu" && here.current === "calm" ? (
          <button
            data-sx-feature="shell_layout_choice_back_to_classic"
            type="button"
            className={styles.back}
            onClick={() => pick("classic")}
          >
            Back to classic
          </button>
        ) : null}
      </div>
      <div
        className={styles.options}
        role="radiogroup"
        aria-labelledby={labelId}
      >
        {LAYOUT_OPTIONS.map((option) => (
          <button
            data-sx-feature="shell_layout_personal_select"
            data-sx-value={controlChoiceValue(["classic", "calm"], option.id)}
            data-sx-kind="change"
            key={option.id}
            type="button"
            role="radio"
            aria-checked={here.current === option.id}
            className={styles.option}
            onClick={() => pick(option.id)}
          >
            <span className={styles.dot} aria-hidden="true" />
            <span className={styles.name}>{option.label}</span>
            <span className={styles.line}>{option.line}</span>
          </button>
        ))}
      </div>
    </Tag>
  );
}

/** Settings › Company (owners and admins, computers): the team's default. */
export function TeamLayoutSetting() {
  const here = useLayoutHere();
  const layout = useLayoutState();
  const labelId = useId();
  const [saving, setSaving] = useState<TeamLayout | null>(null);
  const [error, setError] = useState("");
  useLoadLayout(here);
  if (!here.shown || !here.manages) return null;
  const view =
    layout.tenantId === here.tenantId && layout.organisation
      ? layout.view
      : null;
  const team = saving ?? view?.team ?? null;
  const choose = async (ui: TeamLayout) => {
    if (!view || saving || ui === view.team) return;
    setSaving(ui);
    setError("");
    try {
      await setTeamLayout(ui);
    } catch {
      setError("That didn’t save. Try again.");
    } finally {
      setSaving(null);
    }
  };
  return (
    <Panel title="Layout for your team">
      <div className={styles.team}>
        <p id={labelId} className={styles.note}>
          On computers only; phones stay as they are. Anyone can still pick
          their own layout from the You menu.
        </p>
        <div
          className={styles.options}
          data-count="3"
          role="radiogroup"
          aria-labelledby={labelId}
          aria-busy={!view || saving !== null || undefined}
        >
          {TEAM_LAYOUT_OPTIONS.map((option) => (
            <button
              data-sx-feature="shell_layout_team_select"
              data-sx-value={controlChoiceValue(
                ["classic", "calm", "choose"],
                option.id,
              )}
              data-sx-kind="change"
              key={option.id}
              type="button"
              role="radio"
              aria-checked={team === option.id}
              className={styles.option}
              disabled={!view || saving !== null}
              onClick={() => void choose(option.id)}
            >
              <span className={styles.dot} aria-hidden="true" />
              <span className={styles.name}>{option.label}</span>
              <span className={styles.line}>{option.line}</span>
            </button>
          ))}
        </div>
        {error ? (
          <p className={styles.error} role="alert">
            {error}
          </p>
        ) : layout.status === "error" && !view ? (
          <p className={styles.error} role="alert">
            The layout couldn’t load. Open this page again to try again.
          </p>
        ) : null}
      </div>
    </Panel>
  );
}

/**
 * Mounted by the shell while signed in: reads the layout once per workspace
 * (which keeps the first-paint cookies in step) and shows the one-time
 * invite to someone with no pick of their own where the company lets each
 * person choose. "Try it" switches at once; "Not now" never asks again.
 */
export function LayoutSync() {
  const here = useLayoutHere();
  const layout = useLayoutState();
  useLoadLayout(here);
  const invite =
    here.shown &&
    here.current !== "calm" &&
    layout.tenantId === here.tenantId &&
    layout.organisation &&
    layout.view?.invite === true;
  const tenantId = here.tenantId;
  useEffect(() => {
    if (!invite) {
      dismissNotice(LAYOUT_INVITE_ID);
      return;
    }
    try {
      trackOnce(`layout-invite:${tenantId}`, "sx.feature_used", {
        feature: "layout_banner_shown",
      });
    } catch {
      // The invite still shows.
    }
    notify({
      id: LAYOUT_INVITE_ID,
      tone: "info",
      title: LAYOUT_INVITE_TITLE,
      message:
        "Everything one click away. You can go back to the classic layout any time from the You menu.",
      // Asked once: the way in stays on the line the card folds to.
      pillAction: true,
      action: {
        label: "Try it",
        icon: "none",
        run: () => {
          void chooseLayout("calm");
          dismissNotice(LAYOUT_INVITE_ID);
        },
      },
      dismissLabel: "Not now",
      onDismiss: answerInviteNotNow,
      noReport: true,
    });
  }, [invite, tenantId]);
  return null;
}
