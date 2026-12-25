"use client";

/**
 * A fictional organisation for review pages and tutorials (tutorial 09, "Your
 * team and organisation", 23 Oct 2026): Fictional Homes with an owner, an
 * admin, two sellers and one invitation waiting, a verified email domain, and
 * three workspaces to switch between. Its reads and saves are answered in the
 * browser; nothing leaves it. Other reads fall through to whatever answered
 * them before (the Leads fixture's, inside FixtureWorkspace).
 *
 *   ?invite=1          types a fictional address into "Invite people by email"
 *                      and presses Invite, so the question shows
 *   ?switcher=open     opens the workspace switcher
 *   ?logos=1           Fictional Homes has its own logo (owner bug #50);
 *                      Sample Realty keeps its initials
 *
 * A workspace switch is answered here and lands in place, as in the app
 * (owner bug #17): the page starts again under the chosen workspace (its
 * pages still show Fictional Homes' answers: this is a look, not data).
 */

import { useSearchParams } from "next/navigation";
import { Fragment, useEffect, useState, type ReactNode } from "react";

import { WorkspaceAccessContext } from "../../workspace-access";

const OWNER = "00000000-0000-4000-8000-000000000001";
const TENANT = "00000000-0000-4000-8000-000000000004";
const SESSION = "00000000-0000-4000-8000-000000000005";
const OTHER_ORG = "00000000-0000-4000-8000-000000000040";
const PERSONAL = "00000000-0000-4000-8000-000000000041";

// A fictional logo, drawn here (no file, no request).
const FICTIONAL_LOGO = `data:image/svg+xml,${encodeURIComponent(
  "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'>" +
    "<rect width='64' height='64' rx='14' fill='teal'/>" +
    "<path d='M14 33 32 16l18 17v17H38V39H26v11H14z' fill='white'/></svg>",
)}`;

const WORKSPACES = [
  {
    tenant_id: TENANT,
    kind: "organisation" as const,
    name: "Fictional Homes",
    role: "owner" as const,
    sales_xray_enabled: true,
  },
  {
    tenant_id: OTHER_ORG,
    kind: "organisation" as const,
    name: "Sample Realty",
    role: "member" as const,
    sales_xray_enabled: true,
  },
  {
    tenant_id: PERSONAL,
    kind: "personal" as const,
    name: "Vikram Example",
    role: null,
    sales_xray_enabled: true,
  },
];

const day = (daysAgo: number, hour = 11) => {
  const at = new Date();
  at.setDate(at.getDate() - daysAgo);
  at.setHours(hour, 0, 0, 0);
  return at.toISOString();
};

const member = (
  personId: string | null,
  name: string | null,
  email: string,
  role: "owner" | "admin" | "member",
  extra: { joined: number; active: number | null; calls: number },
  inviteId: string | null = null,
) => ({
  person_id: personId,
  invite_id: inviteId,
  name,
  email,
  role,
  status: personId ? "active" : "invited",
  joined_at: personId ? day(extra.joined) : null,
  last_active_at: extra.active === null ? null : day(extra.active, 17),
  minutes_used_30d: extra.calls * 6,
  calls_30d: extra.calls,
});

const MEMBERS = [
  member(OWNER, "vikram example", "vikram@fictionalhomes.in", "owner", {
    joined: 120,
    active: 0,
    calls: 14,
  }),
  member(
    "00000000-0000-4000-8000-000000000002",
    "meera fictional",
    "meera@fictionalhomes.in",
    "admin",
    { joined: 90, active: 0, calls: 31 },
  ),
  member(
    "00000000-0000-4000-8000-000000000003",
    "rahul example",
    "rahul@fictionalhomes.in",
    "member",
    { joined: 60, active: 1, calls: 22 },
  ),
  member(
    "00000000-0000-4000-8000-000000000006",
    "priya sample",
    "priya@fictionalhomes.in",
    "member",
    { joined: 21, active: 2, calls: 11 },
  ),
  member(
    null,
    null,
    "anil@fictionalhomes.in",
    "member",
    { joined: 0, active: null, calls: 0 },
    "00000000-0000-4000-8000-000000000042",
  ),
];

const LOGO_WORKSPACES = WORKSPACES.map((item) =>
  item.tenant_id === TENANT ? { ...item, logo_url: FICTIONAL_LOGO } : item,
);

function install() {
  if (typeof window === "undefined") return true;
  let domains = ["fictionalhomes.in"];
  let autoJoin = true;
  const organisation = () => ({
    tenant_id: TENANT,
    name: "Fictional Homes",
    role: "owner",
    verified_domains: domains,
    auto_join: autoJoin,
    member_count: MEMBERS.filter((item) => item.status === "active").length,
  });
  const failing =
    new URLSearchParams(window.location.search).get("billing") === "fail";
  // ?reviewer=1: a gold reviewer, so the top bar shows the Review chip.
  const reviewer =
    new URLSearchParams(window.location.search).get("reviewer") === "1";
  const ANSWERS: Record<string, () => unknown> = {
    ...(reviewer
      ? {
          "/v1/sales-xray/review/badge": () => ({
            reviewer: true,
            waiting: 3,
          }),
        }
      : {}),
    "/v1/me/sales-xray-profile": () => ({
      name: "vikram example",
      email: "vikram@fictionalhomes.in",
      phone_number_e164: null,
      phone_verified: false,
      profile_complete: true,
      revision: 1,
      photo_url: null,
      // Settings -> Profile's own part (25 Oct 2026): a title, the rest to add.
      handle: null,
      title: "Sales manager",
      team: null,
      details_revision: 0,
      avatar_url: null,
      own_photo: false,
      completion: {
        done: 2,
        total: 6,
        missing: ["photo", "handle", "team", "phone"],
      },
    }),
    ...(failing
      ? {}
      : {
          "/v1/conversation/acquisition/session": () => ({
            allowance: {
              allowance_seconds: 36000,
              committed_seconds: 7200,
              available_seconds: 28800,
            },
          }),
        }),
    // The directory's own logos are API addresses; the drawn one goes to
    // the frame through the context below.
    "/v1/me/sales-xray-workspaces": () => ({
      selected_tenant_id: TENANT,
      workspaces: WORKSPACES,
    }),
    "/v1/organisation": organisation,
    "/v1/organisation/members": () => ({ members: MEMBERS }),
    "/v1/organisation/invites": () => ({ invites: [] }),
    // Seats on the Team tab (30 Oct 2026): six free seats from Authority
    // Closers, held by the members and the one invitation.
    "/v1/organisation/seats": () => {
      const members = MEMBERS.filter((item) => item.status === "active").length;
      const invites = MEMBERS.length - members;
      return {
        paid_seats: 0,
        complimentary_seats: 6,
        total_seats: 6,
        active_members: members,
        pending_invites: invites,
        seats_available: Math.max(0, 6 - members - invites),
        can_buy: true,
      };
    },
    "/v1/organisation/activity": () => ({
      per_day: [],
      per_rep: [],
      members: MEMBERS.filter((item) => item.person_id).map((item) => ({
        person_id: item.person_id,
        calls: item.calls_30d,
        minutes: item.minutes_used_30d,
        reports_ready: Math.round(item.calls_30d / 2),
        last_call_at: item.last_active_at,
      })),
      calls: [],
    }),
    // Connections → Connected apps (owner bug #43, 27 Oct 2026): fictional
    // health with one app needing attention, so the status line is long.
    "/v1/lead-desk/integrations/health": () => ({
      checkedAt: new Date().toISOString(),
      apps: [
        {
          app: "meta_leads",
          name: "Facebook & Instagram lead ads",
          state: "ready",
          words: "2 Pages connected.",
          connections: [
            { id: "page-1", label: "Fictional Homes Pune", state: "ready" },
            { id: "page-2", label: "Fictional Homes Mumbai", state: "ready" },
          ],
          review: {
            state: "pending",
            // A day, as the API sends it ("19 Oct" on screen).
            since: new Date(Date.now() - 3 * 86_400_000)
              .toISOString()
              .slice(0, 10),
            worksNow:
              "Until Meta approves Sales XRay, only people added to our Meta app as testers can connect a Page, and only test leads come through.",
            after:
              "Once Meta approves it, any business can connect its own Pages here.",
          },
          blockers: [
            {
              short: "Ad leads: use a Website form until Meta approves",
              reason: "Meta is still reviewing Sales XRay.",
              fix: "Add a Website form in Leads.",
              page: "/leads?setup=sources",
              action: "Add a Website form",
            },
          ],
          tests: [{ kind: "lead", label: "Send a test lead", needs: [] }],
        },
        {
          app: "google_ads",
          name: "Google Ads lead forms",
          state: "not_set_up",
          configured: false,
          words: "Not available here yet.",
        },
        {
          app: "whatsapp",
          name: "WhatsApp",
          state: "problem",
          words: "The number's access ended. Reconnect it to send again.",
          connections: [
            { id: "wa-1", label: "Fictional Homes sales", state: "problem" },
          ],
        },
        {
          app: "webhook_sources",
          name: "Website forms and other apps",
          state: "ready",
          words: "1 form sending leads.",
          connections: [
            { id: "form-1", label: "Site enquiry form", state: "ready" },
          ],
        },
      ],
    }),
    // The lead ads sheet's Pages, with the older leads already read, so its
    // long lines show at a phone's width (owner bugs #100 and #101).
    "/v1/lead-desk/meta/status": () => ({
      pages: [
        {
          pageId: "page-1",
          name: "Fictional Homes Pune",
          active: true,
          received: 105,
          forms: "all",
          backfill: { state: "done", seen: 102, created: 2, here: 0 },
        },
        {
          pageId: "page-2",
          name: "Fictional Homes Mumbai Western Suburbs",
          active: true,
          received: 2,
          forms: "all",
          backfill: { state: "done", seen: 2, created: 0, here: 0 },
        },
      ],
    }),
    // Connections → AI replies (owner bug #46): suggesting, not yet offered.
    // `&aimode=auto` shows the one that answers by itself.
    "/v1/lead-desk/ai-replies/settings": () => ({
      mode: window.location.search.includes("aimode=auto") ? "auto" : "suggest",
      backIn: 5,
      backOut: 1,
      reach: window.location.search.includes("aimode=auto")
        ? "leads"
        : "answers",
      channels: ["whatsapp"],
      quotePrices: false,
      businessName: "Fictional Homes",
      about:
        "Flats and villas in Pune and Mumbai, from 2 BHK to 4 BHK, ready to move in or under construction.",
      offerings: "2 BHK, 3 BHK, villas, site visits on weekends",
      faqs: [
        {
          question: "Do you help with a home loan?",
          answer: "Yes, our partner banks can pre-approve a loan in a week.",
        },
      ],
      notes: "",
      ready: true,
      available: false,
    }),
    "/v1/organisation/settings": () => ({
      tenant_id: TENANT,
      name: "Fictional Homes",
      legal_name: "Fictional Homes Private Limited",
      gstin: "",
      address: "Baner Road",
      industry: "Real estate",
      team_size: "11-50",
      website: "https://fictionalhomes.in",
      city: "Pune",
      logo_url: null,
    }),
  };
  const before = window.fetch.bind(window);
  const json = (body: unknown, status = 200) =>
    new Response(status === 204 ? null : JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  window.fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    const path = url.replace(/^https?:\/\/[^/]+/, "").split("?")[0];
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "GET" && path in ANSWERS) return json(ANSWERS[path]());
    if (path === "/v1/organisation/domains" && method === "PUT") {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        verified_domains?: string[];
        auto_join?: boolean;
      };
      domains = body.verified_domains ?? domains;
      autoJoin = body.auto_join ?? autoJoin;
      return json(organisation());
    }
    if (path === "/v1/context" && method === "POST") {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        tenant_id?: string;
      };
      return json({ tenant_id: body.tenant_id });
    }
    // An invitation or a role change: accepted, nothing stored.
    if (path.startsWith("/v1/organisation/members") && method !== "GET")
      return json(null, 204);
    return before(input, init);
  };
  return true;
}

/** Sets a controlled input's value the way typing does. */
function type(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function Actions() {
  const query = useSearchParams();
  const invite = query.get("invite") === "1";
  const switcher = query.get("switcher") === "open";
  // ?app=meta: the lead ads sheet opens by itself (owner bugs #100, #101).
  const app = query.get("app");
  // Screenshots can't type or tap on every phone: these do it once.
  useEffect(() => {
    if (!invite && !switcher && !app) return;
    const timer = window.setTimeout(() => {
      if (app === "meta")
        [...document.querySelectorAll<HTMLButtonElement>("button")]
          .find((button) =>
            button.textContent?.includes("Manage Facebook & Instagram"),
          )
          ?.click();
      if (switcher) {
        const trigger = [
          ...document.querySelectorAll<HTMLButtonElement>("button[aria-label]"),
        ].find((button) => {
          const label = button.getAttribute("aria-label") ?? "";
          const shown = button.offsetParent !== null;
          return (
            shown &&
            (label.startsWith("Current workspace") ||
              label.startsWith("Workspace:"))
          );
        });
        trigger?.click();
      }
      if (invite) {
        const field = document.querySelector<HTMLInputElement>(
          'input[placeholder="Invite people by email"]',
        );
        if (!field) return;
        type(field, "neha@fictionalhomes.in");
        window.setTimeout(() => {
          const send = [
            ...(field.form?.querySelectorAll<HTMLButtonElement>("button") ??
              []),
          ].find((button) => button.textContent?.trim() === "Invite");
          send?.click();
        }, 150);
      }
    }, 900);
    return () => window.clearTimeout(timer);
  }, [app, invite, switcher]);
  return null;
}

/**
 * Wrap a review page in this to give it the fictional organisation: its
 * workspaces (with you as owner of Fictional Homes) and its answers.
 */
export function OrganisationFixture({ children }: { children: ReactNode }) {
  useState(install);
  const workspaces =
    useSearchParams().get("logos") === "1" ? LOGO_WORKSPACES : WORKSPACES;
  const [selected, setSelected] = useState({ tenantId: TENANT, round: 0 });
  return (
    <WorkspaceAccessContext.Provider
      value={{
        status: "ready",
        authenticated: true,
        context: {
          personId: OWNER,
          sessionId: SESSION,
          tenantId: selected.tenantId,
        },
        workspaces,
        retry: () => {},
        switched: (tenantId) =>
          setSelected((now) => ({ tenantId, round: now.round + 1 })),
      }}
    >
      <Fragment key={selected.round}>{children}</Fragment>
      <Actions />
    </WorkspaceAccessContext.Provider>
  );
}
