"use client";

/**
 * Settings → Selling (owner, 22 Oct 2026: salespeople need "much more
 * settings"). What a salesperson sets for their own selling, in one place:
 * whether new leads come to them, calling and call logging from this phone,
 * lead alerts, and what AI does with their calls. Managers set the team's
 * rules in Leads setup and AI on calls; here each person sees their own.
 */

import {
  BellRing,
  Building2,
  PhoneCall,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import Link from "next/link";
import {
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import { readCallAi, type CallAiSettings } from "../call-ai/call-ai-client";
import { openSetupStep } from "../capture-setup/permissions-gate";
import { AlertsCard } from "../leads/alerts-card";
import { readMe, type Desk } from "../leads/leads-client";
import { inPhoneApp } from "../leads/native-phone";
import { PhoneLogCard } from "../leads/phone-log-card";
import { TakingSwitch } from "../leads/taking-switch";
import { MyLeave } from "../leads/leave-control";
import type { Availability } from "../leads/leave-client";
import { useDesk } from "../ui/desk";
import { Panel, Skeleton } from "../ui/kit";
import { DidntLoad } from "../ui/didnt-load";
import { useWorkspaceAccess } from "../workspace-access";
import { CompanyCallingPanel } from "./company-calling";
import {
  PhoneAction,
  PhoneLink,
  PhoneRows,
  PhoneRowsGhost,
  PhoneSlot,
} from "./phone-rows";
import styles from "./sections.module.css";

const never = () => () => undefined;

function Line({
  icon,
  title,
  children,
  href,
  action,
  onAction,
}: {
  icon: ReactNode;
  title: string;
  children: ReactNode;
  href?: string;
  action?: string;
  /** The action as a button, when it isn't a page. */
  onAction?: () => void;
}) {
  return (
    <div className={styles.note}>
      <span className={styles.noteIcon} aria-hidden="true">
        {icon}
      </span>
      <span className={styles.noteText}>
        <strong>{title}</strong>
        <span>{children}</span>
      </span>
      {onAction && action ? (
        <button
          data-sx-feature="settings_selling_note"
          type="button"
          className={styles.noteAction}
          onClick={onAction}
        >
          {action}
        </button>
      ) : href && action ? (
        <Link
          data-sx-feature="settings_selling_note"
          href={href}
          className={styles.noteAction}
        >
          {action}
        </Link>
      ) : null}
    </div>
  );
}

type Read<T> =
  | { status: "loading" }
  | { status: "ready"; value: T }
  | {
      status: "none";
    };

export function SellingSettings() {
  // Phone setup opens over the page, inside the phone app only.
  const phoneApp = useSyncExternalStore(never, inPhoneApp, () => false);
  const desk = useDesk();
  const [me, setMe] = useState<Read<Desk["me"]>>({ status: "loading" });
  const [ai, setAi] = useState<Read<CallAiSettings>>({ status: "loading" });
  const [version, setVersion] = useState(0);
  const [availability, setAvailability] = useState<Availability | null>(null);
  const access = useWorkspaceAccess();
  // undefined while this workspace itself is unknown (not read yet, or its
  // read failed too, as a 502 takes both down).
  const workspaceKind = access?.workspaces?.find(
    (workspace) => workspace.tenant_id === access.context?.tenantId,
  )?.kind;
  const knownPersonal = workspaceKind === "personal";

  useEffect(() => {
    const controller = new AbortController();
    readMe(controller.signal)
      .then((value) => setMe({ status: "ready", value }))
      .catch(() => {
        // Outside an organisation there is no lead desk: no leads to take.
        if (!controller.signal.aborted) setMe({ status: "none" });
      });
    readCallAi(controller.signal)
      .then((value) => setAi({ status: "ready", value }))
      .catch(() => {
        if (!controller.signal.aborted) setAi({ status: "none" });
      });
    return () => controller.abort();
  }, [version]);

  // A failed read is "no lead desk" only in a workspace known to be personal.
  // In an organisation, or while the workspace itself is unknown, it is the
  // server's: one card says it didn't load, with Try again (v1.96 device
  // polish, lane P; v1.97: on a 502 the workspace read fails too, and the
  // seller was still told to switch to her organisation).
  if (me.status === "none" && !knownPersonal)
    return (
      <div className={styles.stack}>
        <DidntLoad
          what="Your selling settings"
          onRetry={() => {
            setMe({ status: "loading" });
            setAi({ status: "loading" });
            setVersion((value) => value + 1);
          }}
        />
      </div>
    );

  if (me.status === "none")
    return (
      <div className={styles.stack}>
        <Panel title="Selling">
          <Line
            icon={<Building2 size={18} />}
            title="Leads work inside an organisation"
            href="/leads"
            action="Open Leads"
          >
            Switch to your organisation to take leads, call them and see your
            selling settings.
          </Line>
        </Panel>
      </div>
    );

  const level =
    ai.status === "ready"
      ? ai.value.levels.find((item) => item.id === ai.value.you.level)
      : null;

  if (!desk) {
    if (me.status === "loading" || ai.status === "loading")
      return <PhoneRowsGhost rows={[3, 3]} label="Loading" />;
    const canEdit = ai.status === "ready" && ai.value.can_edit;
    return (
      <div className={styles.stack}>
        <AlertsCard />
        <PhoneRows name="New leads">
          <PhoneSlot>
            <TakingSwitch
              key={`taking-${me.value.taking_leads !== false}`}
              initial={me.value.taking_leads !== false}
              place="row"
              pausedUntil={me.value.paused_until ?? null}
              onLeave={availability?.state === "on_leave"}
              onChanged={() => setVersion((value) => value + 1)}
            />
          </PhoneSlot>
          <MyLeave
            row
            onAvailability={setAvailability}
            onChanged={() => setVersion((value) => value + 1)}
          />
          {me.value.can_manage ? (
            <PhoneLink
              icon={SlidersHorizontal}
              tone="leads"
              title="Who gets new leads"
              href="/settings/lead-rules"
            />
          ) : null}
          <PhoneLink
            icon={BellRing}
            tone="leads"
            title="Lead alerts"
            href="/settings/notifications"
          />
        </PhoneRows>
        <PhoneRows label="Calls from this phone">
          {/* Inside the phone app only; nothing shows in a browser. */}
          <PhoneSlot>
            <PhoneLogCard />
          </PhoneSlot>
          {phoneApp ? (
            <PhoneAction
              feature="settings_selling_phone_setup"
              icon={PhoneCall}
              tone="calls"
              title="Phone setup"
              sub="Recording, folder and uploads"
              onTap={() => openSetupStep()}
            />
          ) : null}
          <PhoneLink
            icon={Sparkles}
            tone="calls"
            title="AI on your calls"
            value={level?.name ?? "Set by your owner"}
            href={canEdit ? "/settings/call-ai" : undefined}
          />
          <PhoneLink
            icon={ShieldCheck}
            tone="calls"
            title="Private calls"
            value="Never logged"
          />
        </PhoneRows>
        {/* Shows only where the workspace calls from a company number. */}
        <CompanyCallingPanel />
      </div>
    );
  }

  return (
    <div className={styles.stack}>
      {me.status === "ready" ? (
        <MyLeave
          onAvailability={setAvailability}
          onChanged={() => setVersion((value) => value + 1)}
        />
      ) : null}
      <Panel title="New leads">
        {me.status === "loading" ? (
          <Skeleton height={56} />
        ) : (
          <TakingSwitch
            key={`taking-${me.value.taking_leads !== false}`}
            initial={me.value.taking_leads !== false}
            place="row"
            pausedUntil={me.value.paused_until ?? null}
            onLeave={availability?.state === "on_leave"}
            onChanged={() => setVersion((value) => value + 1)}
          />
        )}
        {/* Where they are really set (phone personas ph1-37, 1 Nov 2026: the
            hint sent an owner to "Leads → Team", which doesn't exist). */}
        {me.status !== "ready" ? null : me.value.can_manage ? (
          <Line
            icon={<SlidersHorizontal size={18} />}
            title="Who gets new leads"
            href="/settings/lead-rules"
            action="Open"
          >
            Languages, areas and open-lead limits, yours too.
          </Line>
        ) : (
          <p className={styles.hint}>
            Your languages, areas and how many open leads you hold are set by
            your owner or admin.
          </p>
        )}
      </Panel>

      <Panel title="Calling from this phone">
        {/* Inside the Sales Xray phone app only; nothing shows in a browser. */}
        <PhoneLogCard />
        {phoneApp ? (
          <Line
            icon={<PhoneCall size={18} />}
            title="Phone setup"
            action="Set up"
            // The one setup panel, one permission a screen (owner, 12 Dec
            // 2026); with nothing left it shows every tick and Done.
            onAction={() => openSetupStep()}
          >
            Recording, folder and uploads, checked with a test call.
          </Line>
        ) : null}
        <Line icon={<ShieldCheck size={18} />} title="Private calls">
          Only calls with your leads are logged.
        </Line>
      </Panel>

      {/* Shows only where the workspace calls from a company number. */}
      <CompanyCallingPanel />

      <Panel title="Lead alerts">
        <AlertsCard />
        <Line
          icon={<BellRing size={18} />}
          title="New leads and calls due"
          href="/settings/notifications"
          action="Open"
        >
          When a new lead comes in or a call is due.
        </Line>
      </Panel>

      <Panel title="AI on your calls">
        {ai.status === "loading" ? (
          <Skeleton height={56} />
        ) : level ? (
          <Line
            icon={<Sparkles size={18} />}
            title={level.name}
            href={
              ai.status === "ready" && ai.value.can_edit
                ? "/settings/call-ai"
                : undefined
            }
            action={
              ai.status === "ready" && ai.value.can_edit ? "Change" : undefined
            }
          >
            {level.hint}
            {ai.status === "ready" && !ai.value.can_edit
              ? " Your owner or admin chooses this."
              : ""}
          </Line>
        ) : (
          <p className={styles.hint}>
            Your organisation chooses what AI does with recorded calls.
          </p>
        )}
      </Panel>
    </div>
  );
}
