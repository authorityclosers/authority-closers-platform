"use client";

/**
 * Settings → AI apps, for everyone (owner via the orchestrator, 24 Oct 2026:
 * "redo Settings → Connections / Developers"). First the AI apps this person
 * let into their own Sales XRay (Pulse, ChatGPT, Claude…), each with what it
 * may do and a Disconnect; then how to connect one: the address to copy (the
 * screen's one primary action) and the steps for ChatGPT, Claude or any other
 * app that speaks MCP.
 */
import { useEffect, useState } from "react";
import {
  BadgeCheck,
  Check,
  Layers,
  Lock,
  Plus,
  Sparkles,
  Unplug,
} from "lucide-react";

import { dismissNotice, notify } from "../notice-center";
import { PurchaseGate } from "../purchase-policy";
import { readSalesXrayWorkspaces } from "../sales-xray-workspaces";
import {
  Avatar,
  Button,
  Dialog,
  List,
  Panel,
  Row,
  Segmented,
  SkeletonRow,
} from "../ui/kit";
import {
  accessWords,
  disconnectAiApp,
  readAiApps,
  readAppPlan,
  usedWords,
  type AiApp,
  type AppPlan,
} from "./ai-apps-client";
import { AiWritesPanel, AppChangesPanel } from "./ai-changes";
import { CopyButton } from "./copy-button";
import { PhoneFold, PhoneLine, PhoneRows, PhoneRowsGhost } from "./phone-rows";
import { useOrigin } from "./use-origin";
import { Address } from "../ui/address";
import { useDesk } from "../ui/desk";
import { useCanHere } from "../workspace-role";
import family from "../organisation/family.module.css";
import styles from "./ai-apps.module.css";

type Host = "chatgpt" | "claude" | "other";

const HOSTS: { key: Host; label: string }[] = [
  { key: "chatgpt", label: "ChatGPT" },
  { key: "claude", label: "Claude" },
  { key: "other", label: "Other apps" },
];

const STEPS: Record<Host, { steps: string[]; note?: string }> = {
  chatgpt: {
    steps: [
      "In ChatGPT, open Settings, then Apps & Connectors.",
      "Under Advanced settings, turn on Developer mode, then choose Create.",
      "Name it Sales XRay, paste the address, keep OAuth and save.",
      "Sign in to Sales XRay when it asks, and choose what ChatGPT may read.",
    ],
    note: "Developer mode is needed until Sales XRay is in ChatGPT’s app directory. On work plans an admin may need to allow it.",
  },
  claude: {
    steps: [
      "In Claude, open Customize, then Connectors.",
      "Choose Add, then Add custom connector.",
      "Name it Sales XRay, paste the address, then choose Continue and Add.",
      "Choose Connect, sign in to Sales XRay and choose what Claude may read.",
    ],
    note: "On a Team or Enterprise plan, an owner adds it once under Organization settings, then Connectors.",
  },
  other: {
    steps: [
      "In the app’s settings, add a remote MCP server.",
      "Paste the address. The app signs you in with OAuth; there is no key to copy.",
      "Sign in to Sales XRay and choose what the app may read.",
    ],
  },
};

const RETRY_MS = 5000;
const ASK_OWNER = "Ask your workspace owner about the plan.";

/**
 * What this workspace's plan lets AI apps, the API and the CLI do (owner, 27 Oct 2026).
 * Shown once plans apply (not while billing is off). What it doesn't include names the
 * plan that adds it, never a price; on the web a link to the plans, in the Play app
 * and for a member of an organisation only "Ask your workspace owner".
 */
function PlanPanel() {
  const [plan, setPlan] = useState<AppPlan | null>(null);
  // Plans belong to whoever pays (roles.ts "billing.view", workspace-role.ts).
  const canHere = useCanHere();
  const pays = canHere("billing.view") !== false;
  const desk = useDesk();
  useEffect(() => {
    const control = new AbortController();
    readAppPlan(control.signal).then(setPlan, () => undefined);
    return () => control.abort();
  }, []);
  if (!plan || plan.tier === "unbilled") return null;
  const missing = plan.rows.some((row) => !row.included);
  const more = missing ? (
    <p className={styles.planNote}>
      {pays ? (
        <PurchaseGate fallback={ASK_OWNER}>
          <a data-sx-feature="settings_ai_apps_see_plans" href="/plans">
            See plans
          </a>
        </PurchaseGate>
      ) : (
        ASK_OWNER
      )}
    </p>
  ) : null;
  if (!desk)
    return (
      <PhoneRows name="What your plan includes">
        <PhoneFold
          icon={Layers}
          tone="company"
          title="In your plan"
          value={plan.label}
        >
          {plan.rows.map((row) => (
            <PhoneLine
              key={row.key}
              icon={row.included ? Check : Lock}
              title={
                <>
                  {row.label}
                  {row.included ? null : (
                    <small className={styles.lineSub}>
                      {`Comes with ${row.comesWith ?? "a higher plan"}`}
                    </small>
                  )}
                </>
              }
            />
          ))}
          {more}
        </PhoneFold>
      </PhoneRows>
    );
  return (
    <Panel title="What your plan includes" sub={plan.label}>
      {/* Each line whole, on two lines if it needs them: never cut (v1.96). */}
      <ul className={styles.planRows} aria-label="What your plan includes">
        {plan.rows.map((row) => (
          <li key={row.key} className={styles.planRow}>
            <span className={styles.planTile} aria-hidden="true">
              {row.included ? <Check size={18} /> : <Lock size={18} />}
            </span>
            <span className={styles.planText}>
              <strong>{row.label}</strong>
              {/* The tick says "included"; only a locked one needs words. */}
              {row.included ? null : (
                <small>{`Comes with ${row.comesWith ?? "a higher plan"}`}</small>
              )}
            </span>
          </li>
        ))}
      </ul>
      {more}
    </Panel>
  );
}

/** How to connect one: in its own panel, or under a phone's row. */
function ConnectPanel({ bare = false }: { bare?: boolean }) {
  const origin = useOrigin();
  const [host, setHost] = useState<Host>("chatgpt");
  const address = origin ? `${origin}/v1/mcp` : "";
  const guide = STEPS[host];
  const how = (
    <div className={styles.connect} id="connect-ai-app">
      <div className={styles.address}>
        <span className={styles.addressWords}>
          <span className={styles.addressLabel}>Sales XRay address</span>
          <code className={styles.addressText}>
            {address ? <Address value={address} /> : "…"}
          </code>
        </span>
        <CopyButton text={address} label="Copy the address" variant="primary" />
      </div>
      <Segmented
        data-sx-feature="settings_ai_apps_which_app"
        telemetryValues={["chatgpt", "claude", "other"]}
        items={HOSTS}
        value={host}
        onChange={setHost}
        label="Which app"
      />
      <ol className={styles.steps}>
        {guide.steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      {guide.note ? <p className={styles.note}>{guide.note}</p> : null}
      <p className={styles.note} data-explain="">
        An AI app sees only what you can see in Sales XRay, and you choose what
        it may read or add when you sign in. What it adds shows which app sent
        it and can be undone for 7 days. Disconnect it here at any time.
      </p>
    </div>
  );
  return bare ? how : <Panel title="Connect an AI app">{how}</Panel>;
}

export function AiAppsSection() {
  const [apps, setApps] = useState<AiApp[] | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [places, setPlaces] = useState<Map<string, string>>(() => new Map());
  const [leaving, setLeaving] = useState<AiApp | null>(null);
  const [busy, setBusy] = useState(false);
  const desk = useDesk();

  useEffect(() => {
    const control = new AbortController();
    let timer: number | undefined;
    readAiApps(control.signal).then(
      (next) => {
        dismissNotice("ai-apps");
        setApps(next);
      },
      () => {
        if (control.signal.aborted) return;
        // A corner card, and the list keeps its outline while it tries again.
        notify({
          id: "ai-apps",
          tone: "error",
          title: "Your AI apps did not load",
          message: "Trying again in a moment.",
        });
        timer = window.setTimeout(
          () => setAttempt((value) => value + 1),
          RETRY_MS,
        );
      },
    );
    return () => {
      control.abort();
      window.clearTimeout(timer);
    };
  }, [attempt]);

  useEffect(() => {
    const control = new AbortController();
    // Which workspace each app reads, named only when there is more than one.
    readSalesXrayWorkspaces(control.signal).then(
      (choices) =>
        setPlaces(
          new Map(
            choices.workspaces.length > 1
              ? choices.workspaces.map((place) => [
                  place.tenant_id,
                  place.kind === "personal" ? "Personal" : place.name,
                ])
              : [],
          ),
        ),
      () => undefined,
    );
    return () => control.abort();
  }, []);

  const disconnect = (app: AiApp) => {
    setBusy(true);
    disconnectAiApp(app.id).then(
      (next) => {
        setApps(next);
        setLeaving(null);
        setBusy(false);
        notify({
          id: "ai-apps",
          tone: "success",
          title: `${app.name} is disconnected`,
          message: "It can no longer read your Sales XRay.",
        });
      },
      () => {
        setBusy(false);
        notify({
          id: "ai-apps",
          tone: "error",
          title: `${app.name} is still connected`,
          message: "Try Disconnect again in a moment.",
        });
      },
    );
  };

  const leave = (
    <Dialog
      data-sx-feature="settings_ai_apps_dialog"
      open={leaving !== null}
      title={leaving ? `Disconnect ${leaving.name}?` : "Disconnect"}
      description="It stops reading your Sales XRay at once. You can connect it again later."
      onClose={() => (busy ? undefined : setLeaving(null))}
      actions={
        <>
          <Button
            data-sx-feature="settings_ai_apps_keep_it"
            variant="secondary"
            onClick={() => setLeaving(null)}
            disabled={busy}
          >
            Keep it
          </Button>
          <Button
            data-sx-feature="settings_ai_app_disconnect_confirm"
            variant="primary"
            onClick={() => (leaving ? disconnect(leaving) : undefined)}
            disabled={busy}
          >
            {busy ? "Disconnecting…" : "Disconnect"}
          </Button>
        </>
      }
    />
  );

  if (!desk)
    return (
      <div className={styles.page}>
        {apps === null ? (
          <PhoneRowsGhost rows={[2]} label="Loading" />
        ) : (
          <PhoneRows name="Connected AI apps">
            {apps.map((app) => (
              <PhoneFold
                key={app.id}
                face={<Avatar name={app.name} size={36} shape="square" />}
                title={app.name}
                sub={accessWords(app.scopes)}
              >
                <p className={styles.note}>
                  {[
                    app.verified
                      ? app.maker
                        ? `Checked: made by ${app.maker}`
                        : "Checked"
                      : null,
                    usedWords(app),
                    places.get(app.workspaceId),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
                <button
                  data-sx-feature="settings_ai_app_disconnect_open"
                  type="button"
                  className={styles.rowLeave}
                  aria-label={`Disconnect ${app.name}`}
                  onClick={() => setLeaving(app)}
                >
                  Disconnect
                </button>
              </PhoneFold>
            ))}
            <PhoneFold
              icon={Plus}
              tone="leads"
              title="Connect an AI app"
              sub={apps.length ? undefined : "ChatGPT, Claude and others"}
            >
              <ConnectPanel bare />
            </PhoneFold>
          </PhoneRows>
        )}
        <AiWritesPanel />
        <AppChangesPanel />
        <PlanPanel />
        {leave}
      </div>
    );

  return (
    <div className={styles.page}>
      <Panel
        title="Connected AI apps"
        sub={apps && apps.length ? `${apps.length}` : undefined}
      >
        {apps === null ? (
          <div className={styles.outline} aria-busy="true">
            <SkeletonRow avatar={36} />
            <SkeletonRow avatar={36} />
          </div>
        ) : apps.length === 0 ? (
          // One row with the one way on (v1.96: a tall empty card with no
          // button pushed the switches two screens down).
          <div className={styles.emptyRow}>
            <span className={styles.planTile} aria-hidden="true">
              <Sparkles size={18} />
            </span>
            <span className={styles.planText}>
              <strong>No AI apps connected</strong>
              <small>Ask ChatGPT or Claude about your calls and leads.</small>
            </span>
            <button
              data-sx-feature="settings_ai_apps_connect_an_ai_app"
              type="button"
              className={family.primary}
              onClick={() =>
                document
                  .getElementById("connect-ai-app")
                  ?.scrollIntoView({ block: "start", behavior: "smooth" })
              }
            >
              Connect an AI app
            </button>
          </div>
        ) : (
          <List label="Connected AI apps">
            {apps.map((app) => (
              <Row
                key={app.id}
                icon={<Avatar name={app.name} size={36} shape="square" />}
                title={
                  <span className={styles.name}>
                    {app.name}
                    {app.verified ? (
                      <BadgeCheck
                        className={styles.check}
                        size={16}
                        aria-label={
                          app.maker
                            ? `Checked: made by ${app.maker}`
                            : "Checked"
                        }
                      />
                    ) : null}
                  </span>
                }
                meta={[
                  accessWords(app.scopes),
                  usedWords(app),
                  places.get(app.workspaceId),
                ]}
                end={
                  <Button
                    data-sx-feature="settings_ai_app_disconnect_open"
                    variant="secondary"
                    className={styles.disconnect}
                    aria-label={`Disconnect ${app.name}`}
                    title={`Disconnect ${app.name}`}
                    onClick={() => setLeaving(app)}
                  >
                    <Unplug size={16} aria-hidden="true" />
                    <span className={styles.disconnectWord}>Disconnect</span>
                  </Button>
                }
              />
            ))}
          </List>
        )}
      </Panel>
      <PlanPanel />
      <AppChangesPanel />
      <AiWritesPanel />
      <ConnectPanel />
      {leave}
    </div>
  );
}
