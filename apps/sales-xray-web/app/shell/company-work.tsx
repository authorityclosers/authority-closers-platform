"use client";

import {
  CalendarClock,
  ChevronRight,
  LogOut,
  Phone,
  Plus,
  Settings,
  Users,
} from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { useSalesXraySignOut } from "../account-navigation";
import { openBugReport, useReportWaiting } from "../bug-report/open";
import { useCompanyArea } from "../company-areas";
import { DeleteAccountRow } from "../account-delete";
import { CompanyCalls } from "../calls/company-calls";
import { CallRowsSkeleton } from "../calls/call-rows-skeleton";
import { handOverByHand } from "../leads/lead-handoff";
import { CompanyThemeControl } from "../lightbox/theme-provider";
import { can } from "../organisation/roles";
import { leavingOverlay } from "../ui/back-close";
import { Button } from "../ui/kit";
import { late } from "../ui/late";
import { useWorkspaceAccess } from "../workspace-access";
import { AfterCallGuard } from "./after-call-guard";
import { useAppRouter } from "./app-router";
import { ScreenLink } from "./screen-link";
import { CompanyName } from "./company-name";
import css from "../calls/company-calls.module.css";
import styles from "./company-work.module.css";

const Leads = late<{ follow: boolean }>(
  () => import("../leads/company-leads").then((m) => m.CompanyLeads),
  () => <CallRowsSkeleton label="Loading leads" />,
);
const LogCall = late<{
  team: boolean;
  onClose: () => void;
  onPick: (leadId: string) => void;
}>(() => import("../leads/log-call-sheet").then((m) => m.LogCallSheet));
const BugReportHost = late(() =>
  import("../bug-report/bug-report-sheet").then((m) => m.BugReportHost),
);
const Team = late(
  () =>
    import("../organisation/people/company-people").then(
      (m) => m.CompanyPeople,
    ),
  () => <CallRowsSkeleton label="Loading your team" />,
);

function CompanySettings() {
  const access = useWorkspaceAccess();
  const { signOut, signingOut, error } = useSalesXraySignOut("/login");
  const links = [
    ...(can(access?.context?.role, "members.manage")
      ? [["Your team", "/settings/team"]]
      : []),
    ...(access?.issuedCompanyLogin
      ? []
      : [
          [
            (access?.workspaces?.length ?? 0) > 1
              ? "Change company"
              : "Invitations",
            "/organisation/invites",
          ],
        ]),
    ["Privacy policy", "/privacy"],
    ["Terms", "/terms"],
    ["Help and contact", "/contact"],
    ["How deletion works", "/data-deletion"],
  ];
  return (
    <section className={css.page}>
      <h1>Settings</h1>
      <aside className={css.card} aria-label="Logging a call">
        <p className={css.item}>
          This version does not read your phone’s call history. If you called
          outside the app, open the lead and log the call by hand.
        </p>
      </aside>
      <div className={css.card}>
        <div className={css.item}>
          <button
            type="button"
            className={css.row}
            data-sx-feature="company_report_problem"
            onClick={() => openBugReport()}
          >
            <strong className={css.info}>Report a problem</strong>
            <ChevronRight aria-hidden />
          </button>
        </div>
        {links.map(([label, href]) => (
          <div className={css.item} key={href}>
            <ScreenLink href={href} className={css.row}>
              <strong className={css.info}>{label}</strong>
              <ChevronRight aria-hidden />
            </ScreenLink>
          </div>
        ))}
      </div>
      <div className={css.card}>
        <div className={css.item}>
          <CompanyThemeControl />
        </div>
      </div>
      <DeleteAccountRow />
      <Button disabled={signingOut} onClick={() => void signOut()}>
        <LogOut size={18} /> Sign out
      </Button>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

export function CompanyWork() {
  const area = useCompanyArea();
  const access = useWorkspaceAccess();
  const router = useAppRouter();
  const params = useSearchParams();
  const [logging, setLogging] = useState(false);
  // Here with Settings, so the first tap opens it at once; kept for the rest of
  // the visit, for what an error card reports.
  const reportAsked = useReportWaiting();
  const [reporter, setReporter] = useState(false);
  if ((reportAsked || area === "settings") && !reporter) setReporter(true);
  const follow = area === "leads" && params.get("view") === "follow_ups";
  const ctx = access?.context;
  const org = access?.workspaces?.find(
    (w) =>
      w.tenant_id === ctx?.tenantId &&
      w.kind === "organisation" &&
      w.sales_xray_enabled,
  );
  if (
    !ctx ||
    !org ||
    !access?.authenticated ||
    access.confirmed === false ||
    access.status !== "ready"
  )
    return <CallRowsSkeleton label="Checking your company" />;
  const key = [ctx.tenantId, ctx.personId, ctx.sessionId, ctx.role].join(":");
  const tabs = [
    {
      label: "Calls",
      href: "/dashboard",
      Icon: Phone,
      active: area === "today" || area === "week",
    },
    {
      label: "Leads",
      href: "/leads",
      Icon: Users,
      active: area === "leads" && !follow,
    },
    {
      label: "Follow-ups",
      href: "/leads?view=follow_ups",
      Icon: CalendarClock,
      active: follow,
    },
    {
      label: "Settings",
      href: "/settings",
      Icon: Settings,
      active: area === "settings" || area === "team",
    },
  ];
  return (
    <div key={key} className={styles.frame}>
      <div data-shell-content="">
        <header className={styles.head}>
          <CompanyName name={org.name} />
          {can(ctx.role, "leads.work") && (
            <button
              type="button"
              className={styles.add}
              data-sx-feature="company_log_call"
              onClick={() => setLogging(true)}
            >
              <Plus size={20} aria-hidden /> Log a call
            </button>
          )}
        </header>
        <main id="main-content">
          {area === "today" || area === "week" ? (
            <CompanyCalls week={area === "week"} />
          ) : area === "leads" ? (
            <Leads follow={follow} />
          ) : area === "team" ? (
            <Team />
          ) : (
            <CompanySettings />
          )}
        </main>
      </div>
      <nav className={styles.tabs} aria-label="Main">
        {tabs.map(({ label, href, Icon, active }) => (
          <ScreenLink
            key={href}
            href={href}
            aria-label={label}
            aria-current={active ? "page" : undefined}
          >
            <Icon aria-hidden />
          </ScreenLink>
        ))}
      </nav>
      {logging && (
        <LogCall
          team={can(ctx.role, "leads.manage")}
          onClose={() => setLogging(false)}
          onPick={(leadId) => {
            setLogging(false);
            handOverByHand(leadId);
            if (area === "leads") return;
            // The sheet closes onto the page being opened, not back to this one.
            leavingOverlay();
            router?.push("/leads");
          }}
        />
      )}
      {reporter && <BugReportHost />}
      <AfterCallGuard
        openLead={(href) =>
          router ? router.push(href) : window.location.assign(href)
        }
      />
    </div>
  );
}
