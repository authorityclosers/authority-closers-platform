/**
 * Lead stages and "Where your stages go" with a fictional business: made-up
 * people counts, a made-up dataset. `?section=stages&road=full|empty|many|
 * seller|fault|alone` and `&ads=1`; `&lists=1` has lists for other people than
 * buyers (`&pipeline=printers` opens one). Answered in the browser; nothing
 * leaves it.
 */
const at = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000).toISOString();

const WORDS: Record<string, string> = {
  lead: "A new enquiry",
  unreachable: "You couldn't reach them",
  contacted: "You spoke to them",
  qualified: "A good fit and keen",
  appointment_booked: "A meeting or visit is booked",
  appointment_done: "The meeting or visit happened",
  proposal: "They have your quote or proposal",
  application: "They sent forms or documents",
  negotiation: "Agreeing the final terms",
  won: "They bought",
  lost: "They won't buy",
  disqualified: "Not a real lead",
};
type Row = [string, string, string, string, number, string[]?, object?];
const ROWS: Row[] = [
  ["new", "New Lead", "new", "lead", 14, [], { coldLabel: "Unworked" }],
  ["nc", "Not Connected", "not_connected", "unreachable", 6, ["nc_reason"]],
  ["open", "Open Leads", "follow_up", "contacted", 11],
  ["hot", "Interested", "interested", "qualified", 7, ["next_action"]],
  [
    "meet",
    "Meeting Scheduled",
    "interested",
    "appointment_booked",
    5,
    ["meeting"],
  ],
  ["met", "Meeting Done", "interested", "appointment_done", 3],
  ["won", "Won", "won", "won", 4, ["amount"]],
  ["lost", "Closed / Lost", "lost", "lost", 9, ["reason"]],
  ["junk", "Junk", "junk", "disqualified", 2, ["reason"]],
];
const MORE: Row[] = [
  [
    "visit",
    "Site visit with the family",
    "interested",
    "appointment_booked",
    1,
  ],
  ["quote", "Quotation sent and explained", "interested", "proposal", 124],
  ["docs", "Documents", "interested", "application", 0],
  ["terms", "Agreeing on the final price", "interested", "negotiation", 2],
  ["token", "Token paid", "interested", "negotiation", 1],
];

const stage = (
  [key, label, kind, milestone, leads, mustGive = [], extra = {}]: Row,
  count = leads,
) => ({
  key,
  label,
  kind,
  kindWords: "",
  milestone,
  meaning: WORDS[milestone],
  archived: false,
  origin: "saved",
  leads: count,
  visible: true,
  color: null,
  coldLabel: null,
  mustGive,
  ...extra,
});

function journey(road: string) {
  const rows =
    road === "many" ? [...ROWS.slice(0, 6), ...MORE, ...ROWS.slice(6)] : ROWS;
  return {
    version: 4,
    industry: null,
    savedAt: at(400),
    savedBy: null,
    canEdit: road !== "seller",
    kinds: {},
    meanings: {},
    stages: rows.map((row) => stage(row, road === "empty" ? 0 : row[4])),
  };
}

const provider = (id: string, name: string, brand: string, more: object) => ({
  id,
  name,
  brand,
  naming: "stage",
  learns: `${name}'s ads learn which leads become customers and find more like them.`,
  reaches: "Leads with an email or a phone number.",
  destinationWords: "account",
  manualDestination: null,
  connectPath: `/v1/lead-desk/${brand}/connect`,
  available: true,
  configured: true,
  connected: false,
  destination: null,
  on: false,
  testCode: null,
  since: null,
  matches: [],
  needsCheck: 0,
  confirmedAt: null,
  counts: {},
  lastDeliveredAt: null,
  waitingOn: null,
  ...more,
});
const HEARD: Record<string, string | null> = {
  "Not Connected": null,
  Junk: null,
};
const matches = (fresh: boolean) =>
  ROWS.map(([key, label, kind, milestone]) => ({
    stageKey: key,
    stageLabel: label,
    kind,
    milestone,
    suggested: label in HEARD ? null : label,
    saved: label in HEARD ? null : label,
    state: label in HEARD ? "off" : fresh && key === "met" ? "new" : "on",
    words: null,
  }));

function ads(road: string) {
  const alone = road === "alone" || road === "empty";
  const fault = road === "fault";
  return {
    version: 4,
    providers: [
      provider(
        "meta",
        "Meta",
        "meta",
        alone
          ? { destinationWords: "dataset" }
          : {
              destinationWords: "dataset",
              connected: true,
              destination: { id: "910000000000", name: "Fictional Homes" },
              on: true,
              matches: matches(!fault),
              needsCheck: fault ? 0 : 1,
              confirmedAt: at(9000),
              counts: { delivered: 38, pending: fault ? 6 : 0 },
              lastDeliveredAt: at(12),
              waitingOn: fault
                ? "Meta ended the connection. Continue with Meta again to keep sending stages."
                : null,
            },
      ),
      provider("google_ads", "Google Ads", "googleads", {
        naming: "action",
        ...(fault && {
          connected: true,
          destination: { id: "1234567890", name: "Fictional Homes" },
          on: true,
          matches: matches(false),
          waitingOn:
            "Switch Google off and on again: its conversion actions are made anew.",
        }),
      }),
      provider("linkedin", "LinkedIn", "linkedin", { naming: "standard" }),
      provider("tiktok", "TikTok", "tiktok", {}),
      provider("microsoft_ads", "Microsoft Ads", "microsoft", {
        naming: "standard",
        configured: false,
      }),
    ],
    recent: alone
      ? []
      : (
          [
            ["Neha Kapoor", "Meeting Scheduled", "delivered", 12],
            ["Rohit Sample", "Interested", "delivered", 54],
            ["Farah Example", "Won", "rejected", 190],
            ["Kabir Fictional", "Open Leads", "delivered", 300],
          ] as const
        ).map(([leadName, stageLabel, status, minutes], index) => ({
          id: `e${index}`,
          provider: "meta",
          leadId: `l${index}`,
          leadName,
          stageLabel,
          eventName: stageLabel,
          status: fault && !index ? "pending" : status,
          attempts: 1,
          eventTime: at(minutes),
          deliveredAt: null,
          error: null,
          test: false,
        })),
    settling: 0,
    sendsAt: null,
  };
}

const SUPPLIER_STAGES: Row[] = [
  ["ask", "To ask", "new", "lead", 8],
  ["none", "No answer", "not_connected", "unreachable", 3],
  ["asked", "Price asked", "follow_up", "contacted", 6],
  ["price", "Price received", "follow_up", "contacted", 4],
  ["sample", "Sample", "follow_up", "contacted", 2],
  ["chosen", "Chosen", "follow_up", "contacted", 1],
  ["unfit", "Not a fit", "lost", "lost", 0],
];

const list = (
  key: string,
  name: string,
  leads: number,
  position: number,
  more: object = {},
) => ({
  key,
  name,
  position,
  main: position === 0,
  sources: [],
  industry: position === 0 ? "simple" : null,
  leads,
  ...more,
});

/** Lists with a purpose; null for what they don't answer. */
function lists(path: string, purpose: unknown): object | null {
  if (path.endsWith("/purpose/preview"))
    return {
      key: "printers",
      purpose,
      was: "suppliers",
      people: 24,
      joins: purpose === "sales",
      won: 0,
      amount: 0,
      owners_without_access: [],
      new_stages: true,
      stages_to_map: [
        {
          key: "printers:ask",
          from_pipeline: "printers",
          from_step: "ask",
          label: "To ask",
          count: 8,
          to: "ask",
          choices: ["ask", "asked"],
        },
      ],
      targets: SUPPLIER_STAGES.map(([key, label, kind]) => ({
        key,
        label,
        kind,
      })),
    };
  if (path.startsWith("/v1/lead-desk/pipelines"))
    return {
      canEdit: true,
      sources: { meta: "Ad forms", manual: "Added by hand" },
      pipelines: [
        list("main", "Sales", 1240, 0),
        list("creators", "Partners", 318, 1, {
          purpose: "partners",
          word: "creator",
          people: [],
        }),
        list("printers", "Suppliers", 24, 2, {
          purpose: "suppliers",
          word: "printer",
          people: [],
        }),
      ],
    };
  if (path === "/v1/lead-desk/journey?pipeline=printers")
    return {
      ...journey("full"),
      pipeline: "printers",
      stages: SUPPLIER_STAGES.map((row) => stage(row)),
    };
  if (path === "/v1/lead-desk/leads/bulk-jobs") return { jobs: [] };
  return null;
}

/** Answers for the stages pages; a save comes back as it was sent. */
export function stagesFixture() {
  if (typeof window === "undefined") return false;
  const query = new URLSearchParams(window.location.search);
  if (query.get("section") !== "stages") return false;
  const road = query.get("road") ?? "full";
  let kept = journey(road);
  const real = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const path = String(input instanceof Request ? input.url : input).replace(
      /^https?:\/\/[^/]+/,
      "",
    );
    if (query.get("lists")) {
      const sent =
        typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      const said = lists(path, sent?.purpose);
      if (said) return Response.json(said);
    }
    if (path === "/v1/lead-desk/journey" && init?.method === "PUT") {
      const body = JSON.parse(String(init.body)) as {
        stages: { key?: string; label: string }[];
      };
      kept = {
        ...kept,
        version: kept.version + 1,
        stages: body.stages.map((item, index) => ({
          ...stage([`s${index}`, item.label, "interested", "qualified", 0]),
          ...kept.stages.find((old) => old.key === item.key),
          ...item,
          key: item.key ?? `s${index}`,
        })),
      };
      return Response.json(kept);
    }
    if (path === "/v1/lead-desk/journey") return Response.json(kept);
    if (path === "/v1/lead-desk/journey/ads") return Response.json(ads(road));
    if (path === "/v1/lead-desk/journey/ads/meta/quality")
      return Response.json({
        score: 7.2,
        events: 40,
        keys: { email: 74, phone: 100 },
      });
    if (path === "/v1/lead-desk/meta/datasets")
      return Response.json({
        adAccounts: [{ id: "a1", name: "Fictional Homes ads" }],
        datasets: [
          { id: "910000000000", name: "Fictional Homes" },
          { id: "910000000001", name: "Festive offers" },
        ],
      });
    return real(input, init);
  };
  return true;
}
