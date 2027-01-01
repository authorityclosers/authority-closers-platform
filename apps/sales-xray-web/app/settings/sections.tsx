"use client";

/**
 * What each Settings section holds. The account, organisation and connection
 * screens already exist; Settings gathers them (owner, 20 Oct), each in its own
 * section, and adds what had no home (notifications, apps and devices).
 */
import { EmailSettingsPanel } from "../email/email-settings";
import { Monitor, Palette, RefreshCw, Smartphone } from "lucide-react";

import {
  AccountSettings,
  type SettingsBillingProps,
} from "../account-settings";
import { IPHONE_APP_LINE } from "../apps/iphone";
import { PLAY } from "../apps/play";
import { UnsentBeforeSwitch } from "../apps/unsent-before-switch";
import { useIPhoneApp } from "../in-app-client";
import { refreshAppData } from "../shell/refresh-app";
import { ANDROID_APK_URL } from "../apps/release";
import { CallAiSettingsSection } from "../call-ai/call-ai-settings";
import { AlertsCard } from "../leads/alerts-card";
import { CaptureSetupPanel } from "../organisation/capture-setup-panel";
import { OrganisationView } from "../organisation/organisation-view";
import { OrganisationRules } from "../organisation/setup/rules";
import { OrganisationSources } from "../organisation/setup/sources";
import { OrganisationStages } from "../organisation/setup/stages";
import { PulsePanel } from "../organisation/pulse/pulse-panel";
import { BILLING_WITH_OWNER, useApkLinksAllowed } from "../purchase-policy";
import { WhatItUses } from "../ai-memory/what-it-uses";
import { TrainingHub } from "../ai-training/training-hub";
import { TrainingScreen } from "../ai-training/training-screens";
import { AiAppsSection } from "./ai-apps";
import { AnalysisTimeSection } from "./analysis-time";
import { AppScreen } from "./app-screens";
import { CompanyNumberScreen } from "./company-number";
import { ConnectedApps } from "./connected-apps";
import { RazorpayScreen } from "./razorpay";
import { DevelopersSection } from "./developers";
import { DuplicatesSection } from "./duplicates/duplicates";
import { family } from "./family";
import { NotificationPrefs } from "./notification-prefs";
import { MicrophoneAccess } from "../organisation/setup/microphone";
import {
  PhoneAction,
  PhoneFold,
  PhoneLink,
  PhoneRows,
  RowIcon,
  RowsOnDesk,
} from "./phone-rows";
import { PhoneSetupPanel, VibrationPanel } from "./phone-panel";
import { PrivacySettings } from "./privacy";
import { AppUpdatesPage } from "../updates/app-updates-page";
import { CallUploads } from "./call-uploads/call-uploads";
import { ProfileDetailsPanel } from "./profile-details";
import profileStyles from "./profile-details.module.css";
import { SellingSettings } from "./selling";
import { ThemePills } from "./theme-pills";
import { MySounds, TeamSounds } from "./sounds";
import { DeletePage } from "./delete-page/delete-page";
import { TestsPage } from "./tests-page/tests-page";
import { TeamLayoutSetting } from "../shell/layout-choice/layout-choice";
import type { SettingsSectionId } from "./settings-sections";
import { useCanHere } from "../workspace-role";
import styles from "./sections.module.css";

/**
 * The app on this phone: from Google Play, or the download link; and on a
 * computer, its own window (Apps, /apps). That page offers the app file too,
 * so the store apps don't link to it.
 */
function AppPanel() {
  // The Google Play app updates only through Play: no APK link there (Play policy).
  const apkLinks = useApkLinksAllowed();
  const iPhone = useIPhoneApp();
  return (
    <PhoneRows name="The app on your phone">
      {iPhone ? (
        <PhoneLink
          icon={Smartphone}
          tone="leads"
          title="iPhone app"
          sub={IPHONE_APP_LINE}
        />
      ) : apkLinks ? (
        <PhoneFold
          icon={Smartphone}
          tone="leads"
          title="Android app"
          value="Get it"
          adds
        >
          <p className={styles.rowWords}>
            {PLAY.switching}
            <UnsentBeforeSwitch />
          </p>
          <a
            data-sx-feature="settings_sections_download"
            className={styles.download}
            href={PLAY.url}
            rel="noopener"
          >
            {PLAY.get}
          </a>
          <a
            data-sx-feature="settings_sections_file"
            className={styles.fileLink}
            href={ANDROID_APK_URL}
            rel="noopener"
          >
            {PLAY.file}
          </a>
        </PhoneFold>
      ) : (
        <PhoneLink
          icon={Smartphone}
          tone="leads"
          title="Android app"
          value="From Google Play"
        />
      )}
      {apkLinks && !iPhone ? (
        <PhoneLink
          feature="settings_apps_open"
          icon={Monitor}
          tone="calls"
          title="On your computer"
          value="Install"
          href="/apps"
        />
      ) : null}
      <PhoneAction
        feature="settings_sections_refresh_app_data"
        icon={RefreshCw}
        tone="me"
        title="Refresh app data"
        sub="If a screen hangs. You stay signed in."
        onTap={() => void refreshAppData()}
      />
    </PhoneRows>
  );
}

/**
 * Phone & alerts: what reaches this phone and when (owner, 24 Oct 2026:
 * "simpler least steps workflows"): lead alerts, reminders, vibration and
 * usage analytics. v1.96 (device polish): no Appearance and no app here; the
 * phone app, its setup and the look are Apps & devices.
 */
function PhoneAndAlerts() {
  return (
    <div className={styles.stack}>
      {/* What reaches this phone and when (competitor teardown 26). */}
      <NotificationPrefs first={<AlertsCard />} />
      <VibrationPanel />
      <PrivacySettings />
      <p className={styles.hint} data-explain="">
        Product updates show under the bell at the top of the app. Sign-in
        codes, new sign-in methods and invitations always come by email.
      </p>
    </div>
  );
}

/**
 * Apps & devices: the phone app, its setup and call recording, then this
 * device's own look and microphone (v1.96 device polish: it opened on the
 * same Appearance and Notifications as Phone & alerts).
 */
function AppsAndDevices() {
  return (
    <div className={styles.stack}>
      <AppPanel />
      <PhoneSetupPanel />
      <PhoneRows name="This device">
        <li className={styles.lookRow}>
          <RowIcon icon={Palette} tone="me" />
          <span id="device-look">Look</span>
          <ThemePills labelledBy="device-look" />
        </li>
        <MicrophoneAccess row />
      </PhoneRows>
    </div>
  );
}

/**
 * Plan & usage for whoever pays. A member of an organisation reads one calm
 * line instead: no plan, no price, no top-up (roles.ts "billing.view"). It
 * waits while your role is unknown, so a price never shows first. Plan &
 * billing alone: it already names the analysis time and the top-up, so the
 * usage pane's second copy of both and its call counts (the Dashboard's) are
 * gone (owner, production report 124, 3 Nov 2026).
 */
function PlanSection({ billing }: { billing?: SettingsBillingProps }) {
  const canHere = useCanHere();
  const pays = canHere("billing.view");
  if (pays === null) return null;
  if (!pays) return <p className={styles.hint}>{BILLING_WITH_OWNER}</p>;
  return <AccountSettings only={["billing"]} billing={billing} />;
}

type SectionProps = {
  id: SettingsSectionId;
  /** A screen inside the section, by its slug (settings-subscreens.ts). */
  screen?: string;
  /** Inside the organisation hub, which has the organisation's header. */
  headless?: boolean;
  /** Plan & usage's billing from elsewhere (review pages); else it reads its own. */
  billing?: SettingsBillingProps;
};

/** Sections with a look of their own: the profile's banner, the team, the road,
 *  the places leads come from and teaching the AI. */
const OWN_LOOK: ReadonlySet<SettingsSectionId> = new Set([
  "profile",
  "team",
  "stages",
  "sources",
  "ai-replies",
]);

/** Sections made of rows alone: the same rows on a phone and on a computer. */
const ROWS: ReadonlySet<SettingsSectionId> = new Set([
  "selling",
  "ai-apps",
  "analysis-time",
  "privacy",
  "sounds",
  "team-sounds",
  "call-ai",
  "tests",
  "delete",
  "devices",
  "notifications",
]);

/** One Settings page. The others wear one family's plates (family.module.css). */
export function SettingsSectionView(props: SectionProps) {
  if (OWN_LOOK.has(props.id)) return <Section {...props} />;
  const rows = ROWS.has(props.id);
  return (
    <div className={family.look} data-rows={rows ? "" : undefined}>
      {rows ? (
        <RowsOnDesk>
          <Section {...props} />
        </RowsOnDesk>
      ) : (
        <Section {...props} />
      )}
    </div>
  );
}

function Section({ id, billing, screen, headless = false }: SectionProps) {
  switch (id) {
    case "email":
      return <EmailSettingsPanel />;
    case "profile":
      return (
        <>
          {/* One profile card with one status: name, email and phone are in
              it too (owner, 3 Nov 2026: "Your profile 2 of 6" beside
              "Profile: Complete" said two things). */}
          <ProfileDetailsPanel />
          {/* A phone has the look and language on the card itself. */}
          <div className={profileStyles.computerOnly}>
            <AccountSettings only={["general"]} />
          </div>
        </>
      );
    case "selling":
      return screen ? <CompanyNumberScreen /> : <SellingSettings />;
    case "security":
      return <AccountSettings only={["security"]} />;
    case "ai-apps":
      return <AiAppsSection />;
    case "plan":
      return <PlanSection billing={billing} />;
    case "analysis-time":
      return <AnalysisTimeSection />;
    case "privacy":
      return <PrivacySettings />;
    case "sounds":
      return <MySounds />;
    case "team-sounds":
      return <TeamSounds />;
    case "help":
      return <AccountSettings only={["help"]} />;
    case "organisation":
      return (
        <>
          <OrganisationView
            embedded
            headless={headless}
            sections={["company"]}
          />
          {/* Owners and admins, computers only (nothing below 900 px): the
              layout everyone starts on (owner, 11 Dec 2026). */}
          <TeamLayoutSetting />
        </>
      );
    case "tests":
      return <TestsPage />;
    case "delete":
      return <DeletePage />;
    case "team":
      return (
        <OrganisationView embedded headless={headless} sections={["members"]} />
      );
    // The Leads setup the Organisation hub had, in Settings again (round-2
    // board 7, 20 Nov 2026): each part its own section, so no row of tabs.
    case "lead-rules":
      return <OrganisationRules />;
    case "stages":
      // The section's title names it: no second one (owner, bug 192).
      return <OrganisationStages bare />;
    case "duplicates":
      return <DuplicatesSection />;
    case "sources":
      return <OrganisationSources />;
    case "phones":
      return <CaptureSetupPanel />;
    case "call-ai":
      return <CallAiSettingsSection />;
    case "apps":
      // Its own small screen: it is no source of leads (razorpay.tsx).
      if (screen === "razorpay") return <RazorpayScreen />;
      return screen ? <AppScreen slug={screen} /> : <ConnectedApps />;
    case "ai-replies":
      if (!screen) return <TrainingHub />;
      if (screen === "uses") return <WhatItUses />;
      // Every field as it always was, for whoever wants to read them all.
      if (screen === "details")
        return (
          <OrganisationView
            embedded
            sections={["integrations"]}
            integrationParts={["ai"]}
          />
        );
      return <TrainingScreen slug={screen} />;
    case "developers":
      return <DevelopersSection />;
    case "pulse":
      return <PulsePanel />;
    case "notifications":
      return <PhoneAndAlerts />;
    case "call-uploads":
      return <CallUploads />;
    case "app-updates":
      return <AppUpdatesPage />;
    case "devices":
      return <AppsAndDevices />;
  }
}
