/**
 * Lead sources with a fictional business: `?section=sources&places=full|empty|
 * stopped`, and `&from=facebook|google|sheet|app|campaigns` for one place.
 * Made-up Pages, sheets and sites; answered in the browser.
 */
const ago = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000).toISOString();

const form = (id: string, name: string, status = "ACTIVE", leads = 12) => ({
  id,
  name,
  status,
  leads,
});
const pages = (stopped: boolean) => [
  {
    pageId: "910000000000001",
    name: "Fictional Homes",
    active: true,
    account: { id: "77", name: "Asha Fictional", connectedAt: ago(40_000) },
    received: 104,
    lastReceivedAt: ago(4),
    realLeads: true,
    forms: "all",
    formsCovered: [],
    formsOnPage: [
      form("f1", "Site visit enquiry", "ACTIVE", 87),
      form("f2", "Brochure download"),
      form("f3", "Festive offer", "ARCHIVED", 1),
    ],
    problem: stopped
      ? { kind: "token", text: "Facebook signed this account out" }
      : null,
  },
  {
    pageId: "910000000000002",
    name: "Fictional Homes Offers",
    active: false,
    account: { id: "77", name: "Asha Fictional", connectedAt: ago(40_000) },
    received: 0,
    forms: "all",
    formsOnPage: [form("f5", "Plot offer")],
  },
];
const source = (id: string, kind: string, label: string, more: object) => ({
  source_id: id,
  kind,
  label,
  active: true,
  received: 0,
  last_received_at: null,
  endpoint: null,
  sheet_url: null,
  token: null,
  problem: null,
  ...more,
});
/** A tag that a visit of an hour ago saw running. */
const news = (tag_id: string, lead_at: string | null) => ({
  state: "ours",
  at: ago(60),
  tag_id,
  loaded_at: ago(60),
  lead_at,
  twice: false,
});
const site = (id: string, host: string, more: object) => ({
  site_id: id,
  host,
  label: "",
  status: "active",
  platform: "wordpress",
  added: "seen",
  first_seen_at: ago(50_000),
  last_seen_at: ago(3),
  last_page: "/",
  last_lead_at: null,
  test: false,
  views: 0,
  forms: 1,
  fills: 0,
  leads: 0,
  blocked: 0,
  rate: null,
  pages: [],
  ...more,
});

function answers(places: string): Record<string, unknown> {
  const none = places === "empty";
  return {
    "/v1/lead-desk/meta/status": {
      configured: true,
      pages: none ? [] : pages(places === "stopped"),
    },
    "/v1/lead-desk/google/status": {
      configured: true,
      accounts: none
        ? []
        : [
            {
              customerId: "123",
              name: "Fictional Homes",
              active: true,
              test: false,
              received: 14,
              lastPulledAt: ago(6),
              forms: 2,
              sending: 2,
            },
          ],
    },
    "/v1/lead-desk/sources": {
      meta: "ready",
      sources: none
        ? []
        : [
            source("s1", "sheet", "Google Sheet", {
              received: 32,
              last_received_at: ago(190),
            }),
          ],
    },
    "/v1/lead-desk/websites": {
      on: true,
      key: none ? null : "sxw_FictionalFixtureKey00000000000001",
      script_url: "https://app.example.com/sx.js",
      snippet: null,
      period_days: 30,
      sites: none
        ? []
        : [
            site("w1", "fictional-homes.example.com", {
              views: 1240,
              fills: 31,
              leads: 29,
              rate: 0.025,
              last_lead_at: ago(21),
              tags: { google_tag_manager: "GTM-FICT123" },
              tag_news: {
                gtm: news("GTM-FICT123", ago(21)),
                meta: news("123456789012345", null),
              },
            }),
            site("w2", "offers.fictional-homes.example.com", {
              views: 310,
              fills: 12,
              leads: 12,
              rate: 0.039,
              last_lead_at: ago(400),
            }),
          ],
      views: 1550,
      leads: 41,
      rate: 0.028,
      company_pixel: none ? null : "123456789012345",
      now: new Date().toISOString(),
    },
  };
}

export function sourcesFixture() {
  if (typeof window === "undefined") return false;
  const query = new URLSearchParams(window.location.search);
  if (query.get("section") !== "sources") return false;
  const found = answers(query.get("places") ?? "full");
  const real = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const path = String(input instanceof Request ? input.url : input).replace(
      /^https?:\/\/[^/]+/,
      "",
    );
    if (path in found) return Response.json(found[path]);
    if (path.startsWith("/v1/lead-desk/meta/pages/") && path.endsWith("/forms"))
      return Response.json(pages(false)[0].formsOnPage);
    return real(input, init);
  };
  return true;
}
