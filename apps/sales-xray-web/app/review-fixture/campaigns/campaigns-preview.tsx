"use client";

/**
 * Campaigns and "Is tracking working?" with fictional numbers; the reads are
 * answered here and nothing leaves the browser.
 *
 *   /review-fixture/campaigns                 what to stop and what to give more
 *   ?state=first | early | waiting | choose   nothing connected, too few leads,
 *                                             leads waiting, Google's account open
 *   ?state=big                                long names, crores, two currencies
 *   ?page=tracking                            two things to put right
 *   ?page=tracking&state=good | first         all heard, nothing connected
 */

import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";

import { CampaignsRoute } from "../../campaigns/campaigns-page";
import type {
  Advice,
  Board,
  CampaignView,
  Numbers,
  Platform,
  PlatformView,
  Tracking,
  TrackingRow,
} from "../../campaigns/campaigns-client";
import { TrackingRoute } from "../../campaigns/tracking-page";
import { WorkspaceAccessContext } from "../../workspace-access";

const TENANT = "00000000-0000-4000-8000-000000000004";
const LOADED = Date.now();
const back = (minutes: number) =>
  new Date(LOADED - minutes * 60_000).toISOString();

const numbers = (
  amount: number,
  leads: number,
  good: number,
  sales: number,
  untouched = 0,
): Numbers => ({
  leads,
  good,
  sales,
  untouched,
  perLead: leads ? amount / leads : null,
  perGood: good ? amount / good : null,
  perSale: sales ? amount / sales : null,
});

const campaign = (
  platform: Platform,
  id: string,
  name: string,
  amount: number,
  ...rest: [number, number, number, number?]
): CampaignView => ({
  key: `${platform}:${id}`,
  platform,
  name,
  spend: { currency: "INR", amount },
  ...numbers(amount, ...rest),
});

const platform = (
  name: Platform,
  amount: number,
  ...rest: [number, number, number, number?]
): PlatformView => ({
  platform: name,
  state: "on",
  account: "Fictional Homes",
  spend: amount ? [{ currency: "INR", amount }] : [],
  readAt: back(12),
  problem: null,
  unnamed: name === "google" ? 3 : 0,
  teaches: true,
  ...numbers(amount, ...rest),
});

const advice = (kind: Advice["kind"], extra: Partial<Advice> = {}): Advice => ({
  kind,
  stop: null,
  feed: null,
  leads: 0,
  good: 0,
  untouched: 0,
  needed: 0,
  ...extra,
});

const CAMPAIGNS = [
  campaign("meta", "1", "2 BHK Wakad, lead form", 48_200, 142, 31, 6, 9),
  campaign("google", "2", "Flats near Hinjawadi", 39_600, 84, 40, 9),
  campaign("meta", "3", "Festive offer video", 27_400, 96, 3, 0, 11),
  campaign("google", "4", "Brand name", 8_900, 17, 8, 2),
];

function board(state: string, days: 7 | 30): Board {
  const base = { days, currency: "INR" };
  if (state === "first")
    return {
      ...base,
      currency: null,
      advice: advice("nothing"),
      platforms: (["meta", "google"] as const).map((name) => ({
        ...platform(name, 0, 0, 0, 0),
        state: "connect",
        readAt: null,
      })),
      campaigns: [],
    };
  if (state === "early")
    return {
      ...base,
      advice: advice("early", { leads: 22, good: 4, needed: 6 }),
      platforms: [
        platform("meta", 6_400, 22, 4, 0, 3),
        {
          ...platform("google", 0, 0, 0, 0),
          state: "connect",
          readAt: null,
          unnamed: 0,
        },
      ],
      campaigns: [
        campaign("meta", "1", "2 BHK Wakad, lead form", 4_100, 15, 3, 0, 2),
        campaign("meta", "3", "Festive offer video", 2_300, 7, 1, 0, 1),
      ],
    };
  if (state === "big") {
    const long =
      "PMAX_Pune_West_2BHK_3BHK_Hinjawadi_Wakad_Baner_Dec2026_Remarketing_v7";
    return {
      ...base,
      advice: advice("choose", {
        stop: "meta:3",
        feed: "google:2",
        leads: 1_84_210,
        good: 31_480,
      }),
      platforms: [
        {
          ...platform("meta", 4_83_20_000, 1_21_400, 14_300, 2_210, 4_000),
          problem:
            "Continue with Meta again and allow your ads: Sales XRay can't see what they cost.",
        },
        {
          ...platform("google", 1_96_40_000, 62_810, 17_180, 3_104),
          spend: [
            { currency: "INR", amount: 1_96_40_000 },
            { currency: "USD", amount: 41_200 },
          ],
          perLead: null,
          perGood: null,
          perSale: null,
        },
      ],
      campaigns: [
        campaign("google", "2", long, 1_96_40_000, 62_810, 17_180, 3_104),
        campaign(
          "meta",
          "3",
          "दिवाळी ऑफर, पुणे पश्चिम, २ आणि ३ बीएचके घरे",
          4_83_20_000,
          1_21_400,
          300,
          0,
        ),
      ],
    };
  }
  if (state === "waiting")
    return {
      ...base,
      advice: advice("waiting", { leads: 180, good: 6, untouched: 121 }),
      platforms: [
        platform("meta", 75_600, 128, 4, 0, 90),
        platform("google", 48_500, 52, 2, 1, 31),
      ],
      campaigns: CAMPAIGNS,
    };
  return {
    ...base,
    advice: advice("choose", {
      stop: "meta:3",
      feed: "google:2",
      leads: 342,
      good: 83,
    }),
    platforms: [
      platform("meta", 75_600, 238, 34, 6, 20),
      state === "choose"
        ? { ...platform("google", 0, 0, 0, 0), state: "choose", readAt: null }
        : platform("google", 48_500, 104, 49, 11),
    ],
    campaigns: CAMPAIGNS,
  };
}

const row = (
  key: TrackingRow["key"],
  name: string,
  state: TrackingRow["state"],
  words: string,
  extra: Partial<TrackingRow> = {},
): TrackingRow => ({
  key,
  name,
  state,
  words,
  lastAt: null,
  seenBy: null,
  fault: null,
  repair: null,
  test: null,
  tested: null,
  ...extra,
});

function tracking(state: string): Tracking {
  const base: Tracking = {
    rows: [],
    pixel: "284619350772018",
    dataset: "284619350772018",
    datasetName: "Fictional Homes",
    sites: 1,
    metaConnected: true,
    checkedAt: back(1),
  };
  if (state === "first")
    return {
      ...base,
      pixel: null,
      dataset: null,
      sites: 0,
      metaConnected: false,
      rows: [
        row(
          "pixel",
          "Meta Pixel",
          "off",
          "Your website doesn't tell Meta who visits.",
          {
            repair: {
              kind: "pixel",
              label: "Add your Pixel",
              href: null,
              value: null,
            },
          },
        ),
        row(
          "website",
          "Website",
          "off",
          "Forms on your website don't bring leads here yet.",
          {
            repair: {
              kind: "open",
              label: "Connect your website",
              href: "/settings/sources",
              value: null,
            },
          },
        ),
        row(
          "forms",
          "Lead forms",
          "off",
          "Leads from your ads' own forms don't come here yet.",
          {
            repair: {
              kind: "open",
              label: "Connect a form",
              href: "/settings/sources",
              value: null,
            },
          },
        ),
        row(
          "conversions",
          "Conversions API",
          "off",
          "Meta doesn't hear which leads become customers.",
          {
            repair: {
              kind: "meta",
              label: "Continue with Meta",
              href: null,
              value: null,
            },
          },
        ),
        row(
          "google",
          "Google Ads",
          "off",
          "Google doesn't hear which leads become customers.",
          {
            repair: {
              kind: "google",
              label: "Connect Google Ads",
              href: null,
              value: null,
            },
          },
        ),
      ],
    };
  const good = state === "good";
  return {
    ...base,
    rows: [
      good
        ? row(
            "pixel",
            "Meta Pixel",
            "working",
            "Runs on fictional-homes.example.com.",
            {
              lastAt: back(4),
              seenBy: "your website and Meta",
              test: {
                kind: "open_site",
                label: "Open my website",
                value: "https://fictional-homes.example.com/?sx_check=1",
                code: null,
                note: "",
              },
            },
          )
        : row(
            "pixel",
            "Meta Pixel",
            "fault",
            "Your website uses Pixel …4471, your leads go to …2018.",
            {
              fault:
                "Meta can't join a visit to its lead, and can count one lead twice.",
              lastAt: back(4),
              seenBy: "your website",
              repair: {
                kind: "use_pixel",
                label: "Use …2018 for both",
                href: null,
                value: "284619350772018",
              },
              test: {
                kind: "open_site",
                label: "Open my website",
                value: "https://fictional-homes.example.com/?sx_check=1",
                code: null,
                note: "",
              },
            },
          ),
      row(
        "website",
        "Website",
        "working",
        "fictional-homes.example.com is seen. The last lead came 3 hours ago.",
        {
          lastAt: back(26),
          seenBy: "Sales XRay",
          test: {
            kind: "website",
            label: "Send a test",
            value: "s1",
            code: null,
            note: "",
          },
        },
      ),
      row("forms", "Lead forms", "working", "Meta's forms bring leads in.", {
        lastAt: back(190),
        seenBy: "Meta, then Sales XRay",
        test: {
          kind: "forms",
          label: "Send a test",
          value: null,
          code: null,
          note: "",
        },
      }),
      row(
        "conversions",
        "Conversions API",
        "working",
        "Meta took your newest lead stage.",
        {
          lastAt: back(65),
          seenBy: "Meta",
          tested: {
            at: back(40),
            ok: true,
            words:
              "Meta took it. Look for “Sales XRay test” on its Test events screen.",
          },
          test: {
            kind: "conversions",
            label: "Send a test",
            value: null,
            code: null,
            note: "",
          },
        },
      ),
      good
        ? row(
            "google",
            "Google Ads",
            "working",
            "Google counted your lead stages.",
            {
              lastAt: back(1500),
              seenBy: "Google",
              test: {
                kind: "google",
                label: "Check with Google",
                value: null,
                code: null,
                note: "",
              },
            },
          )
        : row("google", "Google Ads", "fault", "Your stages wait here.", {
            fault:
              "In Google Ads, open Goals, then Settings, and accept the customer data terms.",
            repair: {
              kind: "open",
              label: "Open Google Ads",
              href: "https://ads.google.com/aw/conversions",
              value: null,
            },
            test: {
              kind: "google",
              label: "Check with Google",
              value: null,
              code: null,
              note: "",
            },
          }),
    ],
  };
}

/** Two websites, the company's Pixel on one of them. */
const websites = (state: string) => ({
  on: true,
  key: "made-up",
  script_url: "https://app.example/sx.js",
  snippet: "<script></script>",
  period_days: 30,
  sites:
    state === "first"
      ? []
      : ["fictional-homes.example.com", "offers.example.com"].map(
          (host, at) => ({
            site_id: `site-${at}`,
            host,
            label: host,
            status: "active",
            platform: null,
            added: "person",
            first_seen_at: back(900),
            last_seen_at: back(4),
            last_page: "/",
            last_lead_at: back(80),
            test: false,
            views: 10,
            forms: 1,
            fills: 1,
            leads: 1,
            blocked: 0,
            rate: 0.1,
            pages: [],
            tags: { meta_pixel: at ? "910000000000001" : null },
          }),
        ),
  views: 10,
  leads: 1,
  rate: 0.1,
  now: new Date().toISOString(),
  company_pixel: state === "first" ? null : "284619350772018",
});

/** What Meta hears of each stage, and the last events with every ending. */
const stagesToMeta = (state: string) => ({
  version: 3,
  settling: 0,
  sendsAt: null,
  providers: [
    {
      id: "meta",
      name: "Meta",
      naming: "stage",
      destination:
        state === "first"
          ? null
          : { id: "284619350772018", name: "Fictional Homes" },
      on: state !== "first",
      counts: {},
      matches: [
        ["new", "New enquiry", "Lead"],
        ["talk", "Talking", "Talking"],
        ["visit", "Site visit booked", "Site visit booked"],
        ["won", "Won", "Won"],
        ["lost", "Lost", null],
      ].map(([stageKey, stageLabel, saved]) => ({
        stageKey,
        stageLabel,
        kind: "interested",
        milestone: "",
        suggested: stageLabel,
        saved,
        state: saved ? "on" : "off",
        words: null,
      })),
    },
  ],
  recent:
    state === "first"
      ? []
      : (
          [
            ["Neha Example", "Site visit booked", "delivered", 12, null],
            ["Farah Fictional", "Won", "rejected", 190, "meta_190"],
            ["Rohit Sample", "Lead", "pending", 3, null],
            ["Kabir Made Up", "Talking", "dropped", 300, "moved"],
          ] as const
        ).map(([leadName, stageLabel, status, minutes, error], at) => ({
          id: `e${at}`,
          provider: "meta",
          leadId: `l${at}`,
          leadName,
          stageLabel,
          eventName: stageLabel,
          status,
          attempts: 1,
          eventTime: back(minutes),
          deliveredAt: null,
          error,
          test: false,
        })),
});

function answer(state: string, path: string, query: URLSearchParams): unknown {
  if (path.startsWith("/v1/lead-desk/websites/") && path.endsWith("/look"))
    return {
      host: "offers.example.com",
      state: "found",
      tag_manager: false,
      platform: null,
      found: [{ kind: "meta", tag_id: "910000000000001", place: "page" }],
      blocked: [],
      unknown: [],
      looked_at: new Date().toISOString(),
    };
  if (path.startsWith("/v1/lead-desk/websites")) return websites(state);
  if (path.startsWith("/v1/lead-desk/journey/ads")) return stagesToMeta(state);
  if (path.startsWith("/v1/lead-desk/campaigns"))
    return board(state, query.get("days") === "7" ? 7 : 30);
  if (path.startsWith("/v1/lead-desk/tracking/tests"))
    return {
      ok: true,
      waiting: false,
      words: "The test lead is here, under Test leads. It counts nowhere.",
      testId: null,
      leadId: null,
    };
  if (path.startsWith("/v1/lead-desk/tracking")) return tracking(state);
  if (path === "/v1/lead-desk/google/status")
    return {
      configured: true,
      accounts: [
        {
          customerId: "4821557730",
          name: "Fictional Homes",
          active: false,
          test: false,
        },
        {
          customerId: "9036624418",
          name: "Fictional Homes, old",
          active: false,
          test: false,
        },
      ],
    };
  if (path === "/v1/lead-desk/meta/datasets")
    return {
      adAccounts: [],
      datasets: [
        { id: "284619350772018", name: "Fictional Homes" },
        { id: "770913528844471", name: "Old website" },
      ],
    };
  return undefined;
}

function install(state: string) {
  if (typeof window === "undefined") return true;
  const real = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = new URL(
      String(input instanceof Request ? input.url : input),
      window.location.origin,
    );
    if (!url.pathname.startsWith("/v1/")) return real(input, init);
    const body = answer(state, url.pathname, url.searchParams);
    return new Response(
      JSON.stringify(body ?? { detail: "Sample data only." }),
      {
        status: body ? 200 : 404,
        headers: { "content-type": "application/json" },
      },
    );
  };
  return true;
}

function Preview() {
  const query = useSearchParams();
  const state = query.get("state") ?? "";
  useState(() => install(state));
  return (
    <WorkspaceAccessContext.Provider
      value={{
        status: "ready",
        authenticated: true,
        context: {
          personId: "00000000-0000-4000-8000-000000000001",
          sessionId: "00000000-0000-4000-8000-000000000005",
          tenantId: TENANT,
        },
        workspaces: [
          {
            tenant_id: TENANT,
            kind: "organisation",
            name: "Fictional Homes",
            role: "owner",
            sales_xray_enabled: true,
          },
        ],
        retry: () => {},
      }}
    >
      {query.get("page") === "tracking" ? (
        <TrackingRoute />
      ) : (
        <CampaignsRoute />
      )}
    </WorkspaceAccessContext.Provider>
  );
}

export function CampaignsPreview() {
  return (
    <Suspense fallback={null}>
      <Preview />
    </Suspense>
  );
}
