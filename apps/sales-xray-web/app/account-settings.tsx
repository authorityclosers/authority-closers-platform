"use client";

import { controlChoiceValue } from "./ui/kit";
import {
  Bug,
  ChartNoAxesCombined,
  ChevronLeft,
  ChevronRight,
  CircleUserRound,
  CreditCard,
  LifeBuoy,
  LogOut,
  Mail,
  Pencil,
  RefreshCw,
  Settings2,
  ShieldCheck,
  X,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import {
  acquisition,
  parseAllowance,
  record,
  type Allowance,
} from "./acquisition-client";
import { DeleteAccountRow } from "./account-delete";
import { BuildLine } from "./settings/build-line";
import { PlanOverview } from "./settings/plan-overview";
import { openBugReport } from "./bug-report/open";
import { useSalesXraySignOut } from "./account-navigation";
import type { BillingViewProps } from "./billing/billing-view";
import { documentStatus } from "./billing/document-status";
import { revealAboveTabBar } from "./billing/reveal";
import { RefundRequest } from "./billing/refund-request";
import { usePlansOnWebLine, usePurchasesAllowed } from "./purchase-policy";
import { useWorkspaceAccess } from "./workspace-access";
import { SeatsPanel } from "./organisation/seats-panel";
import { can } from "./organisation/roles";
import { useBillingAccount } from "./billing/use-billing-account";
import { count, day, formatMoney, money } from "./billing/money";
import {
  TOP_UP_PACKS,
  PLANS_GST_RATE,
  type DisplayTopUpPack,
} from "./plans/plans-catalogue-fixture";
import { CheckoutDrawer } from "./plans/checkout-drawer";
import { PurchaseShell } from "./plans/purchase-shell";
import { usePurchaseCheckout } from "./plans/use-purchase-checkout";
import {
  AccountProfileRequestError,
  normalizeProfilePhoneInput,
  readAccountProfile,
  updateAccountProfile,
  validE164Phone,
  type AccountProfileRecord,
} from "./account-profile-client";
import { useTheme } from "./lightbox/theme-provider";
import { useFirstCallGuideSwitch } from "./guide-toggle";
import { notify, dismissNotice } from "./notice-center";
import { PROFILE_UPDATED_EVENT } from "./profile-menu";
import { AccountAvatarImage } from "./speaker-avatar";
import { SignInMethods } from "./sign-in-methods";
import { OnOff } from "./organisation/setup/on-off";
import {
  PhoneAction,
  PhoneFold,
  PhoneLink,
  PhoneRows,
} from "./settings/phone-rows";
import { ThemePills } from "./settings/theme-pills";
import { BrandTile } from "./ui/brand-tile";
import { useDesk } from "./ui/desk";
import { LayoutChoice } from "./shell/layout-choice/layout-choice";
import {
  analysedTrend,
  readCallActivity,
  readCallSummary,
  type CallActivity,
  type CallSummary,
} from "./dashboard/dashboard-data";
import { displayName } from "./display-name";
import { Picker } from "./ui/picker";
import knob from "./ui/knob.module.css";
import styles from "./account-view.module.css";

type Loaded<T> =
  | { state: "loading" }
  | { state: "ready"; value: T }
  | { state: "error" };
type LoadedProfile =
  | Loaded<AccountProfileRecord>
  | {
      state: "needs_refresh";
      reason: "conflict" | "uncertain";
    };

type Country = "IN" | "US" | "CA" | "GB" | "AU" | "AE" | "OTHER";
const COUNTRIES: ReadonlyArray<{ value: Country; label: string }> = [
  { value: "IN", label: "India (+91)" },
  { value: "US", label: "United States (+1)" },
  { value: "CA", label: "Canada (+1)" },
  { value: "GB", label: "United Kingdom (+44)" },
  { value: "AU", label: "Australia (+61)" },
  { value: "AE", label: "United Arab Emirates (+971)" },
  { value: "OTHER", label: "Another country or region" },
];

type SectionId =
  | "general"
  | "profile"
  | "usage"
  | "billing"
  | "security"
  | "help";
const SECTIONS: ReadonlyArray<{
  id: SectionId;
  label: string;
  icon: LucideIcon;
}> = [
  { id: "general", label: "General", icon: Settings2 },
  { id: "profile", label: "Profile", icon: CircleUserRound },
  { id: "usage", label: "Usage & activity", icon: ChartNoAxesCombined },
  { id: "billing", label: "Plan & billing", icon: CreditCard },
  { id: "security", label: "Security", icon: ShieldCheck },
  { id: "help", label: "Help & support", icon: LifeBuoy },
];

function sectionFromHash(hash: string, prefix: string): SectionId | null {
  const raw = hash.replace(/^#/, "");
  if (prefix && !raw.startsWith(prefix)) return null;
  const id = raw.slice(prefix.length).toLowerCase();
  return SECTIONS.some((section) => section.id === id)
    ? (id as SectionId)
    : null;
}

function minutes(seconds: number) {
  // Round down so an allowance is never overstated.
  return Math.floor(seconds / 60);
}

/** Used minutes round up, so they and the available ones add up to the total (ph1-42). */
function usedMinutes(seconds: number) {
  return Math.ceil(Math.max(0, seconds) / 60);
}

function initials(name: string | null) {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  return parts
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

/**
 * Settings for the signed-in account: a section list and one pane of rows.
 * The /account page shows it in place; the settings dialog floats it over any
 * screen. On phones the list and the pane are separate steps.
 */
export function AccountSettings({
  hashPrefix = "",
  variant = "page",
  onClose,
  billing,
  only,
}: {
  billing?: SettingsBillingProps;
  hashPrefix?: string;
  variant?: "page" | "dialog";
  onClose?: () => void;
  /**
   * Settings (20 Oct): show just these panes, stacked, without this list;
   * the Settings frame has its own sections and its own way back.
   */
  only?: readonly SectionId[];
}) {
  const [profile, setProfile] = useState<LoadedProfile>({
    state: "loading",
  });
  const [allowance, setAllowance] = useState<Loaded<Allowance>>({
    state: "loading",
  });
  const [editing, setEditing] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [section, setSection] = useState<SectionId>(only?.[0] ?? "general");
  const shows = (id: SectionId) => (only ? only.includes(id) : section === id);
  // Inside Settings on a phone: the same rows as every screen there.
  const phone = !useDesk() && Boolean(only);
  const liveBilling = useBillingAccount(!billing && shows("billing"));
  const [stage, setStage] = useState<"list" | "pane">(only ? "pane" : "list");
  const [selectedTopUp, setSelectedTopUp] = useState<DisplayTopUpPack | null>(
    null,
  );
  const topUp = usePurchaseCheckout(undefined, "/account#billing");
  const purchasesAllowed = usePurchasesAllowed();
  const plansOnWeb = usePlansOnWebLine();
  useEffect(() => {
    if (!topUp.error) return;
    const id = "topup-checkout-error";
    notify({
      id,
      tone: "error",
      title: "Checkout unavailable",
      message: topUp.error,
    });
    return () => dismissNotice(id);
  }, [topUp.error]);
  const tabs = useRef<Partial<Record<SectionId, HTMLButtonElement | null>>>({});
  const { signOut, signingOut, error: signOutError } = useSalesXraySignOut();

  // The URL hash keeps the open section across reloads and shared links.
  useEffect(() => {
    if (only) return;
    const sync = () => {
      const hashId = sectionFromHash(window.location.hash, hashPrefix);
      const searchParams = new URLSearchParams(window.location.search);
      const queryId = searchParams.get("section") as SectionId | null;
      const validQuery =
        queryId && SECTIONS.some((s) => s.id === queryId) ? queryId : null;
      const id = hashId || validQuery;
      if (!id) return;
      setSection(id);
      setStage("pane");
    };
    sync();
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, [hashPrefix, only]);

  const open = useCallback(
    (id: SectionId, focus = false) => {
      setSection(id);
      if (!focus) setStage("pane");
      if (typeof window !== "undefined" && window.history?.replaceState) {
        window.history.replaceState(
          window.history.state,
          "",
          `${window.location.pathname}${window.location.search}#${hashPrefix}${id}`,
        );
      }
      if (focus) tabs.current[id]?.focus();
    },
    [hashPrefix],
  );
  const back = () => setStage("list");

  const onTabKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = SECTIONS.findIndex((item) => item.id === section);
    const last = SECTIONS.length - 1;
    const next =
      event.key === "ArrowDown" || event.key === "ArrowRight"
        ? index === last
          ? 0
          : index + 1
        : event.key === "ArrowUp" || event.key === "ArrowLeft"
          ? index === 0
            ? last
            : index - 1
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : null;
    if (next === null) return;
    event.preventDefault();
    open(SECTIONS[next].id, true);
  };

  // Independent reads: a failed allowance never hides the profile, or vice versa.
  useEffect(() => {
    const controller = new AbortController();
    void readAccountProfile(controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setProfile({ state: "ready", value });
      })
      .catch(() => {
        if (!controller.signal.aborted) setProfile({ state: "error" });
      });
    void acquisition("/session", { signal: controller.signal })
      .then((value) => {
        if (controller.signal.aborted) return;
        setAllowance({
          state: "ready",
          value: parseAllowance(record(value).allowance),
        });
      })
      .catch(() => {
        if (!controller.signal.aborted) setAllowance({ state: "error" });
      });
    return () => controller.abort();
  }, [attempt]);

  const retry = () => {
    setProfile({ state: "loading" });
    setAllowance({ state: "loading" });
    setAttempt((value) => value + 1);
  };
  // Beside Plan & billing, that pane's card already names the analysis time.
  useReadErrorCard(
    shows("usage") && !shows("billing"),
    allowance.state === "error" ? ["your analysis time"] : [],
    retry,
  );

  const who = profile.state === "ready" ? profile.value : null;

  return (
    <div
      className={styles.settings}
      data-variant={only ? "embedded" : variant}
      data-stage={stage}
    >
      {only ? null : (
        <aside className={styles.nav}>
          <header className={styles.navHead}>
            <span className={styles.navMark} aria-hidden="true">
              <AccountAvatarImage key={who?.email} photoUrl={who?.photo_url}>
                {who
                  ? initials(who.name) || <CircleUserRound size={18} />
                  : null}
              </AccountAvatarImage>
            </span>
            <div className={styles.navWho}>
              {variant === "dialog" ? <h2>Settings</h2> : <h1>Account</h1>}
              <p>{who?.email ?? "Sales XRay settings"}</p>
            </div>
            {onClose ? (
              <button
                data-sx-feature="account_settings_close_settings"
                type="button"
                className={styles.close}
                aria-label="Close settings"
                onClick={onClose}
              >
                <X size={18} aria-hidden="true" />
              </button>
            ) : null}
          </header>
          <div
            className={styles.tabs}
            role="tablist"
            aria-label="Account settings"
            aria-orientation="vertical"
            onKeyDown={onTabKey}
          >
            {SECTIONS.map(({ id, label, icon: Icon }) => (
              <button
                data-sx-feature="account_settings_open"
                data-sx-value={controlChoiceValue(
                  [
                    "general",
                    "profile",
                    "usage",
                    "billing",
                    "security",
                    "help",
                  ],
                  id,
                )}
                data-sx-kind="change"
                key={id}
                ref={(node) => {
                  tabs.current[id] = node;
                }}
                type="button"
                role="tab"
                id={`account-tab-${id}`}
                aria-selected={section === id}
                aria-controls={`account-pane-${id}`}
                tabIndex={section === id ? 0 : -1}
                className={styles.tab}
                onClick={() => open(id)}
              >
                <Icon size={17} aria-hidden="true" />
                <span>{label}</span>
                <ChevronRight
                  size={16}
                  aria-hidden="true"
                  className={styles.tabChevron}
                />
              </button>
            ))}
          </div>
        </aside>
      )}

      <div className={styles.content}>
        <Pane
          id="general"
          title="General"
          active={section}
          only={only}
          onBack={back}
        >
          <ThemeRow />
          {/* Computers only (nothing below 900 px): Classic or New. */}
          <LayoutChoice variant="settings" />
          <Row
            label="App language"
            hint="Sales XRay is available in English. Choose the report language when you start an analysis."
          >
            <span>English</span>
          </Row>
          {/* Calls and New analysis live in the navigation, not here (r17 S8). */}
        </Pane>

        <Pane
          id="profile"
          title="Profile"
          active={section}
          only={only}
          onBack={back}
          action={
            profile.state === "ready" && !editing ? (
              <button
                data-sx-feature="account_settings_edit_details"
                type="button"
                className={styles.secondary}
                onClick={() => setEditing(true)}
              >
                <Pencil size={14} aria-hidden="true" /> Edit details
              </button>
            ) : null
          }
        >
          {profile.state === "loading" ? (
            <p className={styles.muted} role="status" aria-busy="true">
              Loading your profile…
            </p>
          ) : profile.state === "error" || profile.state === "needs_refresh" ? (
            <div className={styles.error} role="alert">
              <p>
                {profile.state === "error"
                  ? "Your profile could not be loaded. Refresh before editing or confirming changes."
                  : profile.reason === "conflict"
                    ? "Your profile changed elsewhere. Refresh it before editing again."
                    : "A profile update may have been saved, but its status could not be confirmed. Refresh before editing again."}
              </p>
              <button
                data-sx-feature="account_settings_refresh_profile"
                type="button"
                className={styles.secondary}
                onClick={retry}
              >
                <RefreshCw size={15} aria-hidden="true" /> Refresh profile
              </button>
            </div>
          ) : editing ? (
            <ProfileForm
              profile={profile.value}
              onCancel={() => setEditing(false)}
              onNeedsRefresh={(reason) => {
                setProfile({ state: "needs_refresh", reason });
                setEditing(false);
              }}
              onSaved={(value) => {
                setProfile({ state: "ready", value });
                setEditing(false);
              }}
            />
          ) : (
            <ProfileSummary profile={profile.value} />
          )}
        </Pane>

        <Pane
          id="usage"
          title="Usage & activity"
          active={section}
          only={only}
          onBack={back}
        >
          {shows("usage") ? <CallActivitySummary variant={variant} /> : null}
          <AllowanceSummary allowance={allowance} />
          {purchasesAllowed ? (
            <div className={styles.row}>
              <div className={styles.rowText}>
                <span className={styles.rowLabel}>Need more minutes?</span>
                <span className={styles.rowHint}>
                  Add analysis minutes anytime without changing your monthly
                  subscription.
                </span>
              </div>
              <div className={styles.rowControl}>
                <button
                  data-sx-feature="account_settings_top_up_minutes"
                  type="button"
                  className={styles.secondary}
                  onClick={() => {
                    if (only?.includes("billing")) {
                      document
                        .getElementById("account-pane-billing")
                        ?.scrollIntoView({
                          behavior: "smooth",
                          block: "start",
                        });
                      return;
                    }
                    setSection("billing");
                    if (typeof window !== "undefined")
                      window.location.hash = "billing";
                  }}
                >
                  Top up minutes
                </button>
              </div>
            </div>
          ) : plansOnWeb ? (
            <p className={styles.muted}>{plansOnWeb}</p>
          ) : null}
        </Pane>

        <Pane
          id="billing"
          title="Plan & billing"
          active={section}
          only={only}
          onBack={back}
        >
          <PlanAndBillingPane
            {...(billing ?? liveBilling)}
            active={shows("billing")}
            allowance={
              billing || !liveBilling.usage
                ? allowance
                : {
                    state: "ready",
                    value: {
                      allowance_seconds:
                        liveBilling.usage.allowance.allowanceSeconds,
                      committed_seconds:
                        liveBilling.usage.allowance.committedSeconds,
                      available_seconds:
                        liveBilling.usage.allowance.availableSeconds,
                      ...(liveBilling.usage.allowance.unlimited
                        ? { unlimited: true as const }
                        : {}),
                    },
                  }
            }
            onBuyTopUp={(pack) => {
              topUp.select();
              setSelectedTopUp(pack);
            }}
            variant={variant}
            onRetry={retry}
          />
        </Pane>

        <Pane
          id="security"
          title="Security"
          active={section}
          only={only}
          onBack={back}
        >
          <SignInMethods active={shows("security")} rows={phone} />
          {phone ? (
            <PhoneRows name="This account">
              <PhoneAction
                feature="account_settings_sign_out"
                icon={LogOut}
                tone="problem"
                title={signingOut ? "Signing out…" : "Sign out"}
                label={signingOut ? undefined : "Sign out of this device"}
                busy={signingOut}
                onTap={() => void signOut()}
              />
              <DeleteAccountRow rows />
            </PhoneRows>
          ) : (
            <Row icon={LogOut} label="Sign out of this device">
              <button
                data-sx-feature="account_settings_sign_out"
                type="button"
                className={styles.danger}
                disabled={signingOut}
                onClick={() => void signOut()}
              >
                <LogOut size={15} aria-hidden="true" />
                {signingOut ? "Signing out…" : "Sign out"}
              </button>
            </Row>
          )}
          {signOutError ? (
            <p className={styles.errorText} role="alert">
              {signOutError}
            </p>
          ) : null}
          {phone ? null : (
            <>
              <DeleteAccountRow />
              {/* Privacy says it in one line under the rows (sx-redesign). */}
              <p className={styles.muted}>
                Your calls and reports stay private to you and this workspace.
              </p>
            </>
          )}
        </Pane>

        <Pane
          id="help"
          title="Help & support"
          active={section}
          only={only}
          onBack={back}
        >
          {phone ? (
            <PhoneRows name="Help">
              <FirstCallGuideRow onStart={onClose} phone />
              <PhoneAction
                feature="account_settings_report_a_problem"
                icon={Bug}
                tone="problem"
                title="Report a problem"
                onTap={() => openBugReport()}
              />
              <PhoneLink
                icon={Mail}
                tone="company"
                title="Email support"
                href="mailto:support@authorityclosers.com"
                away
              />
            </PhoneRows>
          ) : (
            <>
              <FirstCallGuideRow onStart={onClose} />
              {/* In the app, with its picture, and its progress in Your reports
              (phone personas ph1-54, 1 Nov 2026: help was email only). */}
              <Row
                label="Report a problem"
                hint="Say what went wrong here in the app. The team sees it at once, and Your reports shows when it's fixed."
              >
                <button
                  data-sx-feature="account_settings_report_a_problem"
                  type="button"
                  className={styles.secondary}
                  onClick={() => openBugReport()}
                >
                  <Bug size={15} aria-hidden="true" />
                  Report a problem
                </button>
              </Row>
              <Row
                label="Contact support"
                hint="Questions about a call, a report or your account? Write to the Authority Closers team."
              >
                <a
                  data-sx-feature="account_settings_email_support"
                  className={styles.secondary}
                  href="mailto:support@authorityclosers.com"
                >
                  <Mail size={15} aria-hidden="true" />
                  Email support
                </a>
              </Row>
            </>
          )}
          <BuildLine />
        </Pane>
      </div>
      {selectedTopUp ? (
        <div className={styles.purchaseShellOverlay}>
          <PurchaseShell
            backHref="/account#billing"
            onClose={() => {
              topUp.select();
              setSelectedTopUp(null);
            }}
          >
            <CheckoutDrawer
              open={Boolean(selectedTopUp)}
              onClose={() => {
                topUp.select();
                setSelectedTopUp(null);
              }}
              item={{ type: "top_up", pack: selectedTopUp }}
              gstRate={PLANS_GST_RATE}
              busy={topUp.busy}
              confirmedOrder={topUp.prepared?.order}
              checkoutProvider={topUp.prepared?.hosted.provider}
              onPay={() => {
                if (selectedTopUp)
                  void topUp.buy({
                    kind: "top_up",
                    account:
                      selectedTopUp.planKey === "personal"
                        ? "personal"
                        : "organisation",
                    planKey: selectedTopUp.planKey,
                    packKey: selectedTopUp.key,
                  });
              }}
            />
          </PurchaseShell>
        </div>
      ) : null}
    </div>
  );
}

function Pane({
  id,
  title,
  active,
  only,
  action,
  onBack,
  children,
}: {
  id: SectionId;
  title: string;
  active: SectionId;
  /** Shown inside the Settings frame: these panes together, no back control. */
  only?: readonly SectionId[];
  action?: ReactNode;
  onBack: () => void;
  children: ReactNode;
}) {
  return (
    <section
      id={`account-pane-${id}`}
      role={only ? undefined : "tabpanel"}
      aria-labelledby={only ? undefined : `account-tab-${id}`}
      aria-label={only ? title : undefined}
      hidden={only ? !only.includes(id) : active !== id}
      className={styles.pane}
    >
      {only?.length === 1 && !action ? null : (
        <div className={styles.paneHead}>
          {only ? null : (
            <button
              data-sx-feature="account_settings_back_to_settings"
              type="button"
              className={styles.back}
              aria-label="Back to settings"
              onClick={onBack}
            >
              <ChevronLeft size={20} aria-hidden="true" />
            </button>
          )}
          <h2>{title}</h2>
          <span className={styles.paneAction}>{action}</span>
        </div>
      )}
      <div className={styles.rows}>{children}</div>
    </section>
  );
}

function Row({
  icon,
  label,
  hint,
  children,
}: {
  icon?: LucideIcon;
  label: string;
  hint?: string;
  children?: ReactNode;
}) {
  const text = (
    <div className={styles.rowText}>
      <span className={styles.rowLabel}>{label}</span>
      {hint ? <span className={styles.rowHint}>{hint}</span> : null}
    </div>
  );
  return (
    <div className={styles.row}>
      {icon ? (
        <div className={styles.rowLead}>
          <BrandTile icon={icon} size={36} tone="ink" />
          {text}
        </div>
      ) : (
        text
      )}
      {children ? <div className={styles.rowControl}>{children}</div> : null}
    </div>
  );
}

function CallActivitySummary({ variant }: { variant: "page" | "dialog" }) {
  const [summary, setSummary] = useState<Loaded<CallSummary | null>>({
    state: "loading",
  });
  const [activity, setActivity] = useState<Loaded<CallActivity | null>>({
    state: "loading",
  });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void readCallSummary(controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setSummary({ state: "ready", value });
      })
      .catch(() => {
        if (!controller.signal.aborted) setSummary({ state: "error" });
      });
    void readCallActivity(controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setActivity({ state: "ready", value });
      })
      .catch(() => {
        if (!controller.signal.aborted) setActivity({ state: "error" });
      });
    return () => controller.abort();
  }, [attempt]);

  const retry = () => {
    setSummary({ state: "loading" });
    setActivity({ state: "loading" });
    setAttempt((value) => value + 1);
  };
  const trend =
    activity.state === "ready" && activity.value
      ? analysedTrend(activity.value)
      : null;

  return (
    <>
      <Row
        label="Call activity"
        hint="Saved calls and analysis activity in your selected workspace."
      >
        <Link
          data-sx-feature="account_settings_open_dashboard"
          className={styles.secondary}
          href="/dashboard"
          replace={variant === "dialog"}
        >
          Open Home
        </Link>
      </Row>
      <section aria-label="Saved call counts">
        {summary.state === "ready" && summary.value ? (
          <>
            <Row label="Saved calls">
              <span>{summary.value.total}</span>
            </Row>
            <Row label="Completed calls">
              <span>{summary.value.completed}</span>
            </Row>
            <Row label="Processing calls">
              <span>{summary.value.processing}</span>
            </Row>
            <Row label="Needs attention">
              <span>{summary.value.needsAttention}</span>
            </Row>
          </>
        ) : (
          <ActivityReadStatus
            value={summary}
            label="Saved call counts"
            onRetry={retry}
          />
        )}
      </section>
      <section aria-label="Recent analysis activity">
        {activity.state === "ready" && activity.value ? (
          <>
            <Row
              label="Calls analysed in the last 30 days"
              hint={`India time${trend ? ` · ${trend.text}` : ""}`}
            >
              <span>{activity.value.analysedLast30Days}</span>
            </Row>
            <Row label="Calls analysed in the previous 30 days">
              <span>{activity.value.analysedPrevious30Days}</span>
            </Row>
          </>
        ) : (
          <ActivityReadStatus
            value={activity}
            label="Recent analysis activity"
            onRetry={retry}
          />
        )}
      </section>
    </>
  );
}

function ActivityReadStatus({
  value,
  label,
  onRetry,
}: {
  value: Loaded<unknown>;
  label: string;
  onRetry: () => void;
}) {
  if (value.state === "loading")
    return (
      <p className={styles.muted} role="status" aria-busy="true">
        Loading {label.toLowerCase()}…
      </p>
    );
  if (value.state === "ready")
    return <p className={styles.muted}>{label}: not available yet.</p>;
  return (
    <div className={styles.error} role="alert">
      <p>{label} could not be loaded.</p>
      <button
        data-sx-feature="account_settings_reload_activity"
        type="button"
        className={styles.secondary}
        onClick={onRetry}
      >
        <RefreshCw size={15} aria-hidden="true" /> Reload activity
      </button>
    </div>
  );
}

function FirstCallGuideRow({
  onStart,
  phone = false,
}: {
  onStart?: () => void;
  phone?: boolean;
}) {
  const guide = useFirstCallGuideSwitch();
  if (!guide) return null;
  if (phone)
    return (
      <PhoneFold
        icon={LifeBuoy}
        tone="leads"
        title="First call guide"
        control={
          <OnOff
            feature="account_settings_first_call_guide"
            label="First call guide"
            on={guide.on}
            onChange={(on) => {
              guide.set(on);
              if (on) onStart?.();
            }}
          />
        }
      />
    );
  return (
    <Row
      label="First call guide"
      hint="Turn it on to start it again on New analysis. It's kept on this device."
    >
      <button
        data-sx-feature="account_settings_first_call_guide"
        type="button"
        role="switch"
        aria-label="First call guide"
        aria-checked={guide.on}
        className={knob.knob}
        onClick={() => {
          guide.set(!guide.on);
          if (!guide.on) onStart?.();
        }}
      >
        <span className={styles.srOnly}>{guide.on ? "On" : "Off"}</span>
      </button>
    </Row>
  );
}

function ThemeRow() {
  const theme = useTheme();
  // The theme control is only released where the provider is enabled.
  if (!theme) return null;
  return (
    // Light or Dark as pills, never a dropdown (sx-redesign, 21 Nov 2026).
    <Row label="Look">
      <ThemePills />
    </Row>
  );
}

function ProfileSummary({ profile }: { profile: AccountProfileRecord }) {
  return (
    <>
      <Row label="Profile photo">
        <span className={styles.profilePhoto} aria-hidden="true">
          <AccountAvatarImage key={profile.email} photoUrl={profile.photo_url}>
            {initials(profile.name) || <CircleUserRound size={28} />}
          </AccountAvatarImage>
        </span>
      </Row>
      <dl className={styles.facts}>
        <div className={styles.row}>
          <dt className={styles.rowLabel}>Name</dt>
          <dd>
            {profile.name ? displayName(profile.name) : "Not provided yet"}
          </dd>
        </div>
        <div className={styles.row}>
          <dt className={styles.rowLabel}>Email</dt>
          <dd>{profile.email}</dd>
        </div>
        <div className={styles.row}>
          <dt className={styles.rowLabel}>Phone</dt>
          <dd>
            {profile.phone_number_e164 ?? "Not provided yet"}
            {profile.phone_number_e164 ? (
              <span
                className={styles.badge}
                data-tone={profile.phone_verified ? "ok" : "pending"}
              >
                {profile.phone_verified ? "Verified" : "Not verified"}
              </span>
            ) : null}
          </dd>
        </div>
        <div className={styles.row}>
          <dt className={styles.rowLabel}>Profile</dt>
          <dd>
            {profile.profile_complete
              ? "Complete"
              : "Incomplete: add your name and phone number"}
          </dd>
        </div>
      </dl>
    </>
  );
}

/** Name and phone, also inside Settings › Profile's one card (profile-details.tsx). */
export function ProfileForm({
  profile,
  onCancel,
  onNeedsRefresh,
  onSaved,
}: {
  profile: AccountProfileRecord;
  onCancel: () => void;
  onNeedsRefresh: (reason: "conflict" | "uncertain") => void;
  onSaved: (profile: AccountProfileRecord) => void;
}) {
  const [name, setName] = useState(profile.name ?? "");
  const [country, setCountry] = useState<Country>(
    !profile.phone_number_e164 || profile.phone_number_e164.startsWith("+91")
      ? "IN"
      : "OTHER",
  );
  const [phone, setPhone] = useState(profile.phone_number_e164 ?? "");
  const [saving, setSaving] = useState(false);
  const [issue, setIssue] = useState("");
  const [refreshReason, setRefreshReason] = useState<
    "conflict" | "uncertain" | null
  >(null);
  const [checkingLatest, setCheckingLatest] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  const checkLatest = useCallback(async () => {
    if (checkingLatest || saving) return;
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    setCheckingLatest(true);
    setIssue("");
    try {
      const latest = await readAccountProfile(current.signal);
      if (current.signal.aborted) return;
      setCheckingLatest(false);
      window.dispatchEvent(new Event(PROFILE_UPDATED_EVENT));
      onSaved(latest);
    } catch {
      if (current.signal.aborted) return;
      setCheckingLatest(false);
      setIssue(
        refreshReason === "conflict"
          ? "The latest profile could not be loaded. Your draft is still here; load the latest profile before saving again."
          : "The save status is still unconfirmed. Your draft is still here; check the latest profile before saving again.",
      );
    }
  }, [checkingLatest, onSaved, refreshReason, saving]);

  const submit = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (saving || refreshReason !== null) return;
      const fullName = name.trim();
      const normalized = normalizeProfilePhoneInput(phone, country);
      if (!fullName) return setIssue("Enter your full name.");
      if (!validE164Phone(normalized))
        return setIssue(
          "Enter the full phone number: + and country code, then 7–15 digits.",
        );
      controller.current?.abort();
      const current = new AbortController();
      controller.current = current;
      setSaving(true);
      setIssue("");
      let updateAccepted = false;
      try {
        await updateAccountProfile(
          {
            full_name: fullName,
            phone_number_e164: normalized,
            expected_revision: profile.revision,
          },
          current.signal,
        );
        updateAccepted = true;
        setRefreshReason("uncertain");
        // Do not call the form saved until the server reread confirms state.
        const saved = await readAccountProfile(current.signal);
        if (current.signal.aborted) return;
        window.dispatchEvent(new Event(PROFILE_UPDATED_EVENT));
        onSaved(saved);
      } catch (error) {
        if (current.signal.aborted) return;
        const status =
          error instanceof AccountProfileRequestError ? error.status : 0;
        if (status === 409) {
          setRefreshReason("conflict");
          setIssue(
            "Your details changed elsewhere. Load the latest profile before saving again.",
          );
        } else if (status === 422) {
          setIssue("Check your name and phone number, then save again.");
        } else if (status === 401) {
          setIssue("Your session ended. Sign in again to save.");
        } else {
          // A transport/server failure can happen after the write committed.
          // Keep the draft, but require a fresh profile read before another PUT.
          setRefreshReason("uncertain");
          setIssue(
            updateAccepted
              ? "Your update was accepted, but the current profile could not be confirmed. Check the latest profile before saving again."
              : "Your update may have been saved, but its status could not be confirmed. Check the latest profile before saving again.",
          );
        }
        setSaving(false);
      }
    },
    [country, name, onSaved, phone, profile.revision, refreshReason, saving],
  );

  return (
    <form className={styles.form} onSubmit={(event) => void submit(event)}>
      <label>
        <span>Full name</span>
        <input
          data-sx-feature="account_settings_name"
          value={name}
          autoComplete="name"
          maxLength={120}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <label>
        <span>Country or region</span>
        <Picker
          data-sx-feature="account_settings_country_or_region"
          title="Country or region"
          value={country}
          options={COUNTRIES.map((choice) => ({
            key: choice.value,
            label: choice.label,
          }))}
          onChange={(key) => setCountry(key as Country)}
        />
      </label>
      <label>
        <span>Phone number</span>
        <input
          data-sx-feature="account_settings_phone"
          value={phone}
          inputMode="tel"
          autoComplete="tel"
          onChange={(event) => setPhone(event.target.value)}
        />
        <small>
          {country === "IN"
            ? "10-digit Indian numbers get +91 automatically."
            : "Include + and the country code."}
        </small>
      </label>
      <p className={styles.muted}>
        Email is your sign-in identity and can’t be changed here.
      </p>
      {issue ? (
        <p className={styles.errorText} role="alert">
          {issue}
        </p>
      ) : null}
      <div className={styles.actions}>
        {refreshReason ? (
          <button
            data-sx-feature="account_settings_check_latest"
            type="button"
            className={styles.secondary}
            disabled={saving || checkingLatest}
            onClick={() => void checkLatest()}
          >
            {checkingLatest ? "Checking profile…" : "Load latest profile"}
          </button>
        ) : null}
        <button
          data-sx-feature="account_settings_save_details"
          data-sx-kind="submit"
          type="submit"
          className={styles.primary}
          disabled={saving || checkingLatest || refreshReason !== null}
        >
          {saving ? "Saving…" : "Save details"}
        </button>
        <button
          data-sx-feature="account_settings_cancel"
          type="button"
          className={styles.secondary}
          disabled={saving || checkingLatest}
          onClick={() =>
            refreshReason ? onNeedsRefresh(refreshReason) : onCancel()
          }
        >
          Cancel
        </button>
      </div>
    </form>
  );
}

const READ_ERROR_NOTICE = "settings-read-error";

/** "a, b and c" */
function listed(items: readonly string[]): string {
  return items.length < 2
    ? (items[0] ?? "")
    : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/**
 * Errors are corner cards (owner rule): a failed read raises one card with
 * one Try again for everything that failed, and the page keeps a quiet
 * placeholder, never red text or a button per block (QA, 23 Oct 2026).
 */
function useReadErrorCard(
  active: boolean,
  failed: readonly string[],
  retry: () => void,
) {
  const latest = useRef(retry);
  useEffect(() => {
    latest.current = retry;
  });
  const what = listed(failed);
  useEffect(() => {
    if (!active || !what) return;
    notify({
      id: READ_ERROR_NOTICE,
      tone: "error",
      title: "Some details didn't load",
      message: `${what[0].toUpperCase()}${what.slice(1)} couldn't be loaded.`,
      action: { label: "Try again", run: () => latest.current() },
    });
    return () => dismissNotice(READ_ERROR_NOTICE);
  }, [active, what]);
}

function AllowanceSummary({ allowance }: { allowance: Loaded<Allowance> }) {
  if (allowance.state === "loading")
    return (
      <p className={styles.muted} role="status" aria-busy="true">
        Loading your analysis time…
      </p>
    );
  if (allowance.state === "error")
    return (
      <p className={styles.muted}>
        {"We couldn't load your analysis time right now."}
      </p>
    );
  const { allowance_seconds, available_seconds, committed_seconds } =
    allowance.value;

  const formatAnalysisTime = (availMins: number, totalMins?: number) => {
    const hours = Math.floor(availMins / 60);
    const remMins = availMins % 60;
    const hoursText =
      availMins >= 60
        ? remMins > 0
          ? `${hours} h ${remMins} min`
          : `${hours} h`
        : null;
    if (totalMins !== undefined && totalMins > 0) {
      return hoursText
        ? `${count(availMins)} of ${count(totalMins)} min (${hoursText}) available`
        : `${count(availMins)} of ${count(totalMins)} min available`;
    }
    return hoursText
      ? `${count(availMins)} min (${hoursText}) available`
      : `${count(availMins)} min available`;
  };

  if (allowance.value.unlimited) {
    return (
      <div className={styles.allowance} data-allowance="unlimited">
        <p className={styles.big}>Unlimited</p>
        <p className={styles.muted}>
          {usedMinutes(committed_seconds)} min used or reserved by analyses.
        </p>
      </div>
    );
  }
  if (allowance_seconds <= 0 && available_seconds <= 0)
    return (
      <div className={styles.allowance} data-allowance="none">
        <p className={styles.big}>No analysis time yet</p>
        <p className={styles.muted}>Ask the AC team to allot minutes.</p>
      </div>
    );
  const share =
    allowance_seconds > 0
      ? Math.min(1, available_seconds / allowance_seconds)
      : 1;
  const availMins = minutes(available_seconds);
  const totalMins =
    allowance_seconds > 0 ? minutes(allowance_seconds) : undefined;
  return (
    <div className={styles.allowance} data-allowance="finite">
      <p className={styles.big}>{formatAnalysisTime(availMins, totalMins)}</p>
      {allowance_seconds > 0 ? (
        <span
          className={styles.meter}
          role="meter"
          aria-label="Analysis time available"
          aria-valuemin={0}
          aria-valuemax={allowance_seconds}
          aria-valuenow={available_seconds}
        >
          <span style={{ width: `${share * 100}%` }} />
        </span>
      ) : null}
      <p className={styles.muted}>
        {usedMinutes(committed_seconds)} min used or reserved by analyses.
      </p>
    </div>
  );
}

export type SettingsBillingProps = BillingViewProps & {
  onBuyTopUp?: (pack: DisplayTopUpPack) => void;
  topUpPacks?: DisplayTopUpPack[];
};

/** Verified billing data and actions arrive as props; AUT-880 supplies the client. */
export function PlanAndBillingPane({
  active = true,
  allowance,
  variant,
  onRetry,
  mePlan = null,
  subs = null,
  documents,
  status = "error",
  invoicesStatus = status,
  busy = false,
  error,
  onRefresh,
  onCancel,
  onRefund,
  onBuyTopUp,
  topUpPacks = TOP_UP_PACKS,
}: SettingsBillingProps & {
  active?: boolean;
  allowance: Loaded<Allowance>;
  variant?: "page" | "dialog";
  onRetry: () => void;
}) {
  const [cancelAsk, setCancelAsk] = useState(false);
  // The confirm opens below the fold on phones: bring it up, clear of the tab
  // bar (QA, 23 Oct 2026).
  const revealConfirm = useCallback((box: HTMLDivElement | null) => {
    if (box) requestAnimationFrame(() => revealAboveTabBar(box));
  }, []);
  const purchasesAllowed = usePurchasesAllowed();
  const plansOnWeb = usePlansOnWebLine();
  const refundable = documents?.find(
    (document) => document.refund?.state === "available",
  );
  // Offer only the top-up the selected workspace can buy: Personal in a personal
  // workspace, Organisation in an organisation (unknown: both).
  const access = useWorkspaceAccess();
  const here = access?.workspaces?.find(
    (workspace) => workspace.tenant_id === access.context?.tenantId,
  );
  const workspaceKind = here?.kind;
  // Seats live with billing (owner's bug 185, 6 Nov 2026), for those Team
  // showed them to: owners, admins and Finance.
  const seesSeats =
    variant !== "dialog" &&
    here?.kind === "organisation" &&
    (here.role === "owner" ||
      here.role === "admin" ||
      can(here.role, "billing.view"));
  const packs = workspaceKind
    ? topUpPacks.filter(
        (pack) =>
          (pack.planKey === "personal") === (workspaceKind === "personal"),
      )
    : topUpPacks;
  const current = subs?.current;
  const isCancelled = current?.cancelAtPeriodEnd === true;
  const canCancel =
    current && ["active", "past_due", "halted"].includes(current.status);
  const loading = status === "loading";
  const unread = !loading && status !== "ready";
  useReadErrorCard(
    active,
    [
      unread ? "your plan details" : null,
      documents && purchasesAllowed && invoicesStatus === "error"
        ? "your invoices"
        : null,
      allowance.state === "error" ? "your analysis time" : null,
    ].filter((item): item is string => item !== null),
    () => {
      onRefresh?.();
      onRetry();
    },
  );
  useEffect(() => {
    if (!active || status !== "ready" || !error) return;
    const id = "settings-billing-error";
    notify({
      id,
      tone: "error",
      title: "Billing update failed",
      message: error,
    });
    return () => dismissNotice(id);
  }, [active, error, status]);

  // Settings' Plan & billing, summary first (sx-redesign board, pick 07 C,
  // owner 21 Nov 2026); the purchase dialog keeps its long form.
  if (variant !== "dialog")
    return (
      <PlanOverview
        allowance={allowance}
        mePlan={mePlan}
        subs={subs}
        documents={documents}
        status={status}
        invoicesStatus={invoicesStatus}
        busy={busy}
        onCancel={onCancel}
        onRefund={onRefund}
        onBuyTopUp={onBuyTopUp}
        packs={packs}
        purchasesAllowed={purchasesAllowed}
        plansOnWeb={plansOnWeb}
        seesSeats={seesSeats}
      />
    );

  return (
    <div className={styles.billingBlock}>
      <div className={styles.billingCard}>
        <div className={styles.billingCardHead}>
          <div>
            <h3>Current subscription</h3>
            <p className={styles.muted}>Your plan and billing schedule.</p>
          </div>
          <span
            className={styles.badge}
            data-tone={
              unread
                ? undefined
                : current?.status === "active" && !isCancelled
                  ? "ok"
                  : "pending"
            }
          >
            {loading
              ? "Loading…"
              : unread
                ? "Couldn't load"
                : isCancelled
                  ? "Cancels at period end"
                  : current?.status === "active"
                    ? "Active"
                    : current?.status === "pending_authorisation"
                      ? "Awaiting payment"
                      : current?.status === "past_due"
                        ? "Payment due"
                        : current?.status === "halted"
                          ? "Paused"
                          : current
                            ? "Ended"
                            : "No subscription"}
          </span>
        </div>

        {loading ? (
          <div
            className={styles.billingSkeleton}
            role="status"
            aria-busy="true"
          >
            <span>Loading billing details…</span>
            <i />
            <i />
            <i />
          </div>
        ) : status !== "ready" ? (
          <p className={styles.muted}>
            {"We couldn't load your plan details right now."}
          </p>
        ) : (
          <dl className={styles.facts}>
            <div className={styles.row}>
              <dt className={styles.rowLabel}>Plan</dt>
              <dd>{mePlan?.plan.name ?? current?.planName ?? "—"}</dd>
            </div>
            {purchasesAllowed ? (
              <div className={styles.row}>
                <dt className={styles.rowLabel}>Price</dt>
                <dd>
                  {current
                    ? `${formatMoney(current.amount)} / ${current.interval === "month" ? "month" : "year"}${current.amount.gstInclusive ? " · GST included" : ""}`
                    : "No subscription"}
                </dd>
              </div>
            ) : null}

            {current?.seats ? (
              <div className={styles.row}>
                <dt className={styles.rowLabel}>Seats</dt>
                <dd>
                  {current.seats} {current.seats === 1 ? "seat" : "seats"}
                </dd>
              </div>
            ) : null}
            {mePlan ? (
              <div className={styles.row}>
                <dt className={styles.rowLabel}>Call length</dt>
                <dd>
                  Calls up to {count(mePlan.longestCallSeconds / 60)} minutes
                  long
                </dd>
              </div>
            ) : null}
            <div className={styles.row}>
              <dt className={styles.rowLabel}>
                {isCancelled ? "Access through" : "Next renewal"}
              </dt>
              <dd>
                {isCancelled
                  ? day(current?.currentPeriod?.end ?? null) || "—"
                  : current?.renewsAt
                    ? purchasesAllowed
                      ? `${day(current.renewsAt)} · ${formatMoney(current.amount)}`
                      : day(current.renewsAt)
                    : status === "ready" && !current
                      ? "No renewal scheduled"
                      : "—"}
              </dd>
            </div>
          </dl>
        )}

        {status === "ready" &&
        (!current || !purchasesAllowed) &&
        (purchasesAllowed || plansOnWeb) ? (
          <p className={styles.muted}>
            {purchasesAllowed
              ? "No subscription yet. View plans when you’re ready to choose one."
              : plansOnWeb}
          </p>
        ) : null}

        <div className={styles.actions}>
          {purchasesAllowed ? (
            <Link
              data-sx-feature="account_settings_plans_open"
              className={styles.primary}
              href="/plans"
              replace={variant === "dialog"}
            >
              {current ? "Change or upgrade plan" : "Choose a plan"}
            </Link>
          ) : null}

          {current &&
            !isCancelled &&
            (cancelAsk ? (
              <div className={styles.confirmCancelBox} ref={revealConfirm}>
                <p className={styles.muted}>
                  Renewal stops; access continues to the end of the period.
                </p>
                <div className={styles.actions}>
                  <button
                    data-sx-feature="account_settings_yes_stop_renewal"
                    type="button"
                    className={styles.danger}
                    disabled={busy || !onCancel}
                    onClick={() => onCancel?.(current.subscriptionId)}
                  >
                    Yes, stop renewal
                  </button>
                  <button
                    data-sx-feature="account_settings_keep_renewal"
                    type="button"
                    className={styles.secondary}
                    disabled={busy}
                    onClick={() => setCancelAsk(false)}
                  >
                    Keep renewal
                  </button>
                </div>
              </div>
            ) : (
              <button
                data-sx-feature="account_settings_cancel_renewal"
                type="button"
                className={styles.secondary}
                disabled={busy || status !== "ready" || !canCancel || !onCancel}
                onClick={() => setCancelAsk(true)}
              >
                Cancel renewal
              </button>
            ))}
          {purchasesAllowed && onRefund && refundable ? (
            <RefundRequest
              refund={refundable.refund}
              amount={formatMoney(refundable.amount)}
              onRequest={onRefund}
              className={styles.secondary}
            />
          ) : null}
        </div>
        {purchasesAllowed && current?.renewalNeedsCustomerApproval ? (
          <p className={styles.muted}>
            Your bank will ask you to approve each renewal above ₹15,000.
          </p>
        ) : null}
      </div>

      {seesSeats ? <SeatsPanel version={0} /> : null}

      <div className={styles.billingCard}>
        <div className={styles.billingCardHead}>
          <h3>Analysis time</h3>
          <Link
            data-sx-feature="account_settings_analyse_a_call"
            className={styles.secondary}
            href="/analysis/new"
            replace={variant === "dialog"}
          >
            Analyse a call
          </Link>
        </div>
        <AllowanceSummary allowance={allowance} />
      </div>

      {purchasesAllowed ? (
        <div className={styles.billingCard}>
          <div className={styles.billingCardHead}>
            <div>
              <h3>Need more minutes?</h3>
              <p className={styles.muted}>
                Add analysis minutes without changing your subscription.
              </p>
            </div>
          </div>
          <div className={styles.topUpsMiniGrid}>
            {packs.map((pack) => {
              const total =
                pack.pricePaise +
                (pack.gstInclusive
                  ? 0
                  : Math.round(pack.pricePaise * PLANS_GST_RATE));
              return (
                <div className={styles.topUpMiniCard} key={pack.key}>
                  <div className={styles.topUpMiniHead}>
                    <span>
                      {pack.title} · {pack.minutes} min
                    </span>
                    <span className={styles.topUpMiniPrice}>
                      {money(pack.pricePaise)}
                      {pack.gstInclusive ? "" : " + GST"}
                    </span>
                  </div>
                  <p className={styles.muted}>
                    {pack.gstInclusive
                      ? "GST included"
                      : `${money(total)} total incl. GST`}{" "}
                    · {pack.audience}
                  </p>
                  <button
                    data-sx-feature="account_settings_top_up_min"
                    type="button"
                    className={styles.secondary}
                    disabled={busy || !onBuyTopUp}
                    onClick={() => onBuyTopUp?.(pack)}
                  >
                    Top up {pack.minutes} min
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {documents && purchasesAllowed ? (
        <div className={styles.billingCard}>
          <div className={styles.billingCardHead}>
            <h3>Invoices &amp; Receipts</h3>
          </div>
          {invoicesStatus === "loading" ? (
            <p className={styles.muted} role="status">
              Loading invoices…
            </p>
          ) : invoicesStatus !== "ready" ? (
            <p className={styles.muted}>
              Invoices and receipts are currently unavailable.
            </p>
          ) : documents.length === 0 ? (
            <p className={styles.muted}>No invoices or receipts yet.</p>
          ) : (
            <div className={styles.invoiceTableWrap}>
              <table className={styles.invoiceTable}>
                <thead>
                  <tr>
                    <th scope="col">Date</th>
                    <th scope="col">Description</th>
                    <th scope="col">Amount</th>
                    <th scope="col">Status</th>
                    <th scope="col">Documents</th>
                  </tr>
                </thead>
                <tbody>
                  {documents.map((document) => (
                    <tr key={document.id}>
                      <td data-label="Date">{day(document.createdAt)}</td>
                      <td data-label="Description">{document.description}</td>
                      <td data-label="Amount">
                        {formatMoney(document.amount)}
                      </td>
                      <td data-label="Status">{documentStatus(document)}</td>
                      <td data-label="Documents">
                        {document.invoiceHref ? (
                          <a
                            data-sx-feature="account_settings_invoice"
                            href={document.invoiceHref}
                            className={styles.muted}
                          >
                            Invoice
                          </a>
                        ) : null}
                        {document.invoiceHref && document.receiptHref
                          ? " · "
                          : null}
                        {document.receiptHref ? (
                          <a
                            data-sx-feature="account_settings_receipt"
                            href={document.receiptHref}
                            className={styles.muted}
                          >
                            Receipt
                          </a>
                        ) : null}
                        {!document.invoiceHref && !document.receiptHref
                          ? "—"
                          : null}
                        {onRefund && document.refund?.state === "available" ? (
                          <>
                            {" · "}
                            <RefundRequest
                              refund={document.refund}
                              amount={formatMoney(document.amount)}
                              onRequest={onRefund}
                              className={styles.secondary}
                            />
                          </>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : null}

      <p className={styles.muted}>
        <b>Satisfaction guarantee:</b> Full refund within 7 days if none of this
        payment&apos;s minutes were used.
      </p>
    </div>
  );
}
