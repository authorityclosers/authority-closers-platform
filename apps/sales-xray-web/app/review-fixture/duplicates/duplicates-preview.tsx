"use client";

/**
 * Settings > Duplicates with made-up leads of Fictional Homes, for review and
 * pictures. Its reads and decisions are answered in the browser; nothing
 * leaves it, and a merge, "Two people" and "Take back" work as in the app.
 *
 *   ?state=few       a few pairs, and two merges that can be taken back
 *   ?state=one       one pair, nothing merged
 *   ?state=none      nothing to check (&merged=1: with the two merges)
 *   ?state=many      more than the list holds at a time
 *   ?state=waiting   the list never answers
 *   ?state=failed    the list answers with an error
 *   ?state=seller    a seller opened the address
 *   &decide=fail     a decision doesn't go through
 *   &decide=slow     a decision takes its time
 *   &pair=<id>       opens that pair, as a lead's page does
 *   &compare=waiting the two side by side never answer (failed: with an error)
 */
import { useSearchParams } from "next/navigation";
import { useState, useSyncExternalStore, type ReactNode } from "react";

import { AcquisitionShell } from "../../acquisition-shell";
import { SettingsSectionView } from "../../settings/sections";
import { SettingsShell } from "../../settings/settings-shell";
import type {
  DuplicateCompare,
  DuplicateLead,
  DuplicatePair,
  Merge,
} from "../../settings/duplicates/duplicates-client";
import { WorkspaceAccessContext } from "../../workspace-access";
import { OrganisationFixture } from "../_fixtures/organisation-fixture";
import { FixtureWorkspace } from "../leads/leads-preview";

const OWNER = "00000000-0000-4000-8000-000000000001";
const SESSION = "00000000-0000-4000-8000-000000000005";
const TENANT = "00000000-0000-4000-8000-000000000004";
const RAHUL = {
  owner_person_id: "00000000-0000-4000-8000-000000000003",
  owner_name: "Rahul Example",
};
const PRIYA = {
  owner_person_id: "00000000-0000-4000-8000-000000000006",
  owner_name: "Priya Sample",
};
const NOBODY = { owner_person_id: null, owner_name: null };

const ago = (days: number, minutes = 0) =>
  new Date(Date.now() - days * 86_400_000 - minutes * 60_000).toISOString();
const id = (kind: string, at: number) =>
  `${kind}0000000-0000-4000-8000-0000000000${String(at).padStart(2, "0")}`;

let made = 0;
const lead = (
  name: string,
  more: Partial<DuplicateLead> & { days: number },
): DuplicateLead => {
  const { days, ...said } = more;
  made += 1;
  return {
    lead_id: id("a", made),
    name,
    company: null,
    city: null,
    phone_last4: null,
    phone: null,
    email: null,
    stage_label: "New lead",
    source_label: "Website form",
    received_at: ago(days),
    activity: 0,
    ...NOBODY,
    ...said,
  };
};

const pair = (
  at: number,
  band: DuplicatePair["band"],
  reasons: string[],
  against: string[],
  first: DuplicateLead,
  second: DuplicateLead,
): DuplicatePair => ({
  pair_id: id("b", at),
  band,
  score: band === "certain" ? 0.96 : 0.78,
  reasons,
  against,
  first,
  second,
  computed_at: ago(0, 40),
});

const PAIRS: readonly DuplicatePair[] = [
  pair(
    1,
    "certain",
    ["same phone number", "names 71% alike"],
    [],
    lead("Asha Verma", {
      days: 9,
      city: "Pune",
      phone_last4: "0142",
      email: "asha.verma@example.com",
      stage_label: "Interested",
      source_label: "Facebook lead ads",
      activity: 6,
      ...RAHUL,
    }),
    lead("Asha V", {
      days: 2,
      city: "Pune",
      phone_last4: "0142",
      stage_label: "Not connected",
      activity: 2,
      ...PRIYA,
    }),
  ),
  pair(
    2,
    "certain",
    ["same email", "same name"],
    ["different phones"],
    lead("Kabir Malhotra", {
      days: 31,
      company: "Malhotra Interiors",
      phone_last4: "0177",
      email: "kabir@example.com",
      stage_label: "Site visit booked",
      source_label: "Google Ads",
      activity: 4,
      ...RAHUL,
    }),
    lead("Kabir Malhotra", {
      days: 1,
      phone_last4: "0190",
      email: "kabir@example.com",
      ...NOBODY,
    }),
  ),
  pair(
    3,
    "probable",
    ["same email apart from a typo", "names 92% alike", "same city"],
    ["different phones"],
    lead("Meenakshi Subramaniam Venkataraghavan", {
      days: 12,
      city: "Navi Mumbai",
      phone_last4: "0118",
      email: "meenakshi.venkataraghavan@example.com",
      source_label: "Facebook lead ads, Diwali offer form",
      activity: 1,
      ...PRIYA,
    }),
    lead("Meenakshi S Venkataraghavan", {
      days: 12,
      city: "Navi Mumbai",
      phone_last4: "0163",
      email: "meenakshi.venkataragavan@example.com",
      source_label: "Website form",
      ...PRIYA,
    }),
  ),
  pair(
    4,
    "probable",
    ["same phone number", "same company"],
    ["different names"],
    lead("Sunita Rao", {
      days: 48,
      company: "Rao Sample Traders",
      phone_last4: "0125",
      stage_label: "In talks",
      source_label: "Imported sheet",
      activity: 11,
      ...RAHUL,
    }),
    lead("Girish Rao", {
      days: 3,
      company: "Rao Sample Traders",
      phone_last4: "0125",
      source_label: "Imported sheet",
      ...NOBODY,
    }),
  ),
  pair(
    5,
    "probable",
    ["names 96% alike", "same company", "came in within 10 minutes"],
    [],
    lead("Farhan Shaikh", {
      days: 5,
      company: "Sample Foods",
      email: "farhan@example.com",
      ...NOBODY,
    }),
    lead("Farhaan Shaikh", {
      days: 5,
      company: "Sample Foods",
      phone_last4: "0181",
      ...NOBODY,
    }),
  ),
];

const until = (from: string) =>
  new Date(Date.parse(from) + 30 * 86_400_000).toISOString();
const merged = (
  at: number,
  names: [string, string],
  days: number,
  owner: typeof RAHUL | typeof NOBODY,
): Merge => ({
  merge_id: id("c", at),
  kept_lead_id: id("d", at),
  kept_name: names[0],
  merged_lead_id: id("e", at),
  merged_name: names[1],
  owner_why: owner.owner_person_id ? "active" : "nobody",
  created_at: ago(days),
  undo_until: until(ago(days)),
  undone_at: null,
  ...owner,
});
const MERGES: readonly Merge[] = [
  merged(1, ["Neha Kulkarni", "Neha K"], 2, RAHUL),
  merged(2, ["Imran Qureshi", "Imran Qureshi"], 17, NOBODY),
];

const compared = (one: DuplicatePair): DuplicateCompare => {
  const [first, second] = [one.first, one.second];
  const keep = (second.activity ?? 0) > (first.activity ?? 0) ? second : first;
  const sellers = [first, second].filter((side) => side.owner_person_id);
  const two =
    sellers.length === 2 &&
    sellers[0].owner_person_id !== sellers[1].owner_person_id;
  return {
    pair: one,
    keep_lead_id: keep.lead_id,
    owner_person_id:
      keep.owner_person_id ?? sellers[0]?.owner_person_id ?? null,
    owner_name: keep.owner_name ?? sellers[0]?.owner_name ?? null,
    owner_why: two ? "asked" : sellers.length ? "active" : "nobody",
    choose_owner: two,
    owner_choices: two
      ? sellers.map((side) => ({
          person_id: side.owner_person_id!,
          name: side.owner_name!,
        }))
      : [],
  };
};

/** Answers the page's own requests here, before anything else sees them. */
function install() {
  if (typeof window === "undefined") return true;
  const query = new URLSearchParams(window.location.search);
  const state = query.get("state") ?? "few";
  const decide = query.get("decide");
  const compare = query.get("compare");
  let pairs = [
    ...(state === "none" ? [] : state === "one" ? PAIRS.slice(1, 2) : PAIRS),
  ];
  const more = state === "many" ? 69 : 0;
  let merges = [
    ...(state === "few" || state === "many" || query.get("merged") === "1"
      ? MERGES
      : []),
  ];
  const undone = new Map<string, DuplicatePair[]>();
  const before = window.fetch.bind(window);
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  // How much each was worked on comes with the comparison only.
  const listed = ({ first, second, ...said }: DuplicatePair) => ({
    ...said,
    first: { ...first, activity: null },
    second: { ...second, activity: null },
  });
  const list = () =>
    json({
      pairs: pairs.map(listed),
      total: pairs.length + more,
      counts: {},
    });
  const wait = (ms: number) =>
    new Promise((done) => window.setTimeout(done, ms));
  window.fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    const path = url.replace(/^https?:\/\/[^/]+/, "").split("?")[0];
    const desk = path.match(/^\/v1\/lead-desk\/(duplicates|merges)(\/.*)?$/);
    if (!desk) return before(input, init);
    const method = (init?.method ?? "GET").toUpperCase();
    const rest = desk[2] ?? "";
    const body = JSON.parse(String(init?.body ?? "{}")) as {
      command_id?: string;
      lead_ids?: [string, string];
      keep?: string;
      owner_person_id?: string;
    };
    if (method === "GET") {
      if (desk[1] === "merges") return json({ merges });
      if (!rest) {
        if (state === "waiting") return new Promise<Response>(() => undefined);
        if (state === "failed") return json({}, 503);
        return list();
      }
      if (compare === "waiting") return new Promise<Response>(() => undefined);
      if (compare === "failed") return json({}, 503);
      const one = PAIRS.find((item) => item.pair_id === rest.slice(1));
      await wait(250);
      return one
        ? json(compared(one))
        : json({ detail: "This pair isn't waiting for review any more." }, 404);
    }
    await wait(decide === "slow" ? 60_000 : 450);
    if (decide === "fail")
      return json({ detail: "Sales XRay isn't answering. Try again." }, 503);
    if (rest === "/scan") return list();
    if (rest.endsWith("/not-same")) {
      pairs = pairs.filter((item) => item.pair_id !== rest.split("/")[1]);
      return list();
    }
    if (rest === "/merge") {
      const [one, other] = body.lead_ids!;
      const both = PAIRS.flatMap((item) => [item.first, item.second]);
      const kept = both.find((side) => side.lead_id === body.keep)!;
      const gone = both.find(
        (side) =>
          [one, other].includes(side.lead_id) && side.lead_id !== kept.lead_id,
      )!;
      const seller = both.find(
        (side) => side.owner_person_id === body.owner_person_id,
      );
      const from = pairs.filter((item) =>
        [item.first.lead_id, item.second.lead_id].includes(gone.lead_id),
      );
      const next: Merge = {
        merge_id: body.command_id!,
        kept_lead_id: kept.lead_id,
        kept_name: kept.name,
        merged_lead_id: gone.lead_id,
        merged_name: gone.name,
        owner_person_id:
          seller?.owner_person_id ??
          kept.owner_person_id ??
          gone.owner_person_id,
        owner_name: seller?.owner_name ?? kept.owner_name ?? gone.owner_name,
        owner_why: "active",
        created_at: ago(0),
        undo_until: until(ago(0)),
        undone_at: null,
      };
      undone.set(next.merge_id, from);
      pairs = pairs.filter((item) => !from.includes(item));
      merges = [next, ...merges];
      return json(next);
    }
    const back = merges.find((item) => item.merge_id === rest.split("/")[1]);
    if (!back) return json({ detail: "This merge isn't here." }, 404);
    merges = merges.filter((item) => item !== back);
    return json({ ...back, undone_at: ago(0) });
  };
  return true;
}

/** A seller of Fictional Homes, for the page's own words to them. */
function Seller({ children }: { children: ReactNode }) {
  return (
    <WorkspaceAccessContext.Provider
      value={{
        status: "ready",
        authenticated: true,
        context: { personId: OWNER, sessionId: SESSION, tenantId: TENANT },
        workspaces: [
          {
            tenant_id: TENANT,
            kind: "organisation",
            name: "Fictional Homes",
            role: "member",
            sales_xray_enabled: true,
          },
        ],
        retry: () => {},
      }}
    >
      {children}
    </WorkspaceAccessContext.Provider>
  );
}

function Screen() {
  // After the organisation's own answers, so these are asked first.
  useState(install);
  return (
    <AcquisitionShell
      authenticated
      homeHref="/"
      active="account"
      pageName="Settings"
      mobileFit={false}
    >
      <SettingsShell>
        <SettingsSectionView id="duplicates" />
      </SettingsShell>
    </AcquisitionShell>
  );
}

const noChange = () => () => {};

export function DuplicatesPreview() {
  const seller = useSearchParams().get("state") === "seller";
  // Only in the browser, where its answers are.
  const here = useSyncExternalStore(
    noChange,
    () => true,
    () => false,
  );
  if (!here) return null;
  return (
    <FixtureWorkspace>
      <OrganisationFixture>
        {seller ? (
          <Seller>
            <Screen />
          </Seller>
        ) : (
          <Screen />
        )}
      </OrganisationFixture>
    </FixtureWorkspace>
  );
}
