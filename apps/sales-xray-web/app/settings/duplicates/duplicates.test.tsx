// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const said = vi.hoisted(() => ({
  notify: vi.fn(),
  dismiss: vi.fn(),
}));
vi.mock("../../notice-center", () => ({
  notify: said.notify,
  dismissNotice: said.dismiss,
}));

import {
  WorkspaceAccessContext,
  type WorkspaceAccessValue,
} from "../../workspace-access";
import {
  sayWaiting,
  useWaitingPairs,
  type DuplicateLead,
  type DuplicatePair,
  type Merge,
} from "./duplicates-client";
import { DuplicatesSection } from "./duplicates";
import styles from "./duplicates.module.css";
// The sheet's code is here before a test taps a row.
import "./pair-sheet";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

/* ---------- A made-up company and its server ---------- */

const RAHUL = { owner_person_id: "p-rahul", owner_name: "rahul example" };
const PRIYA = { owner_person_id: "p-priya", owner_name: "priya sample" };
const NOBODY = { owner_person_id: null, owner_name: null };

const lead = (
  id: string,
  name: string,
  more: Partial<DuplicateLead> = {},
): DuplicateLead => ({
  lead_id: id,
  name,
  company: null,
  city: null,
  phone_last4: null,
  phone: null,
  email: null,
  stage_label: "New lead",
  source_label: "Website form",
  received_at: "2026-12-14T06:00:00Z",
  activity: null,
  ...NOBODY,
  ...more,
});

const uuid = (at: number) =>
  `b0000000-0000-4000-8000-0000000000${String(at).padStart(2, "0")}`;
const pair = (
  at: number,
  first: DuplicateLead,
  second: DuplicateLead,
  reasons: string[],
  against: string[] = [],
): DuplicatePair => ({
  pair_id: uuid(at),
  band: "certain",
  score: 0.95,
  reasons,
  against,
  first,
  second,
  computed_at: "2026-12-23T04:00:00Z",
});

const ASHA = lead("asha", "asha verma", { phone_last4: "0142", ...RAHUL });
const ASHA_V = lead("asha-v", "asha v", { phone_last4: "0142", ...PRIYA });
const ASHA_3 = lead("asha-3", "asha varma", { email: "asha@example.com" });
const PAIRS = [
  pair(1, ASHA, ASHA_V, ["same phone number", "names 71% alike"]),
  pair(
    2,
    lead("kabir", "kabir malhotra", RAHUL),
    lead("kabir-2", "kabir malhotra"),
    ["same email", "same name"],
    ["different phones"],
  ),
  // The lead merged away stands in this one too.
  pair(3, ASHA_V, ASHA_3, ["names 80% alike"]),
];

const merge = (more: Partial<Merge> = {}): Merge => ({
  merge_id: "m-1",
  kept_lead_id: "neha",
  kept_name: "neha kulkarni",
  merged_lead_id: "neha-2",
  merged_name: "neha k",
  owner_why: "active",
  created_at: "2026-12-21T06:00:00Z",
  undo_until: "2027-01-20T06:00:00Z",
  undone_at: null,
  ...RAHUL,
  ...more,
});

type Sent = { method: string; path: string; body: Record<string, unknown> };
type Answer = { status?: number; body?: unknown } | "never" | "offline";

let pairs: DuplicatePair[];
let merges: Merge[];
let total: number | null;
let sent: Sent[];
/** What the server answers instead, by "METHOD /path". */
let instead: Record<string, Answer | undefined>;

const PAIR_GONE = "This pair isn't waiting for review any more.";
const list = () => ({ pairs, total: total ?? pairs.length, counts: {} });

function answer({ method, path, body }: Sent): Answer {
  const said = instead[`${method} ${path}`];
  if (said) return said;
  if (method === "GET" && path === "/duplicates") return { body: list() };
  if (method === "GET" && path === "/merges") return { body: { merges } };
  if (path === "/duplicates/scan") return { body: list() };
  const [, , id, act] = path.split("/");
  if (path.startsWith("/duplicates/") && method === "GET") {
    const one = PAIRS.find((item) => item.pair_id === id);
    if (!one) return { status: 404, body: { detail: PAIR_GONE } };
    const two = !!one.first.owner_person_id && !!one.second.owner_person_id;
    return {
      body: {
        pair: {
          ...one,
          first: { ...one.first, activity: 6 },
          second: { ...one.second, activity: 2 },
        },
        keep_lead_id: one.first.lead_id,
        owner_person_id: one.first.owner_person_id,
        owner_name: one.first.owner_name,
        owner_why: two ? "asked" : one.first.owner_name ? "active" : "nobody",
        choose_owner: two,
        owner_choices: two
          ? [
              { person_id: "p-rahul", name: "rahul example" },
              { person_id: "p-priya", name: "priya sample" },
            ]
          : [],
      },
    };
  }
  if (act === "not-same") {
    pairs = pairs.filter((item) => item.pair_id !== id);
    return { body: list() };
  }
  if (path === "/duplicates/merge") {
    const [one, other] = body.lead_ids as [string, string];
    const all = PAIRS.flatMap((item) => [item.first, item.second]);
    const gone = body.keep === one ? other : one;
    const named = (which: string) =>
      all.find((item) => item.lead_id === which)!.name;
    const next = merge({
      merge_id: `merge-${String(body.command_id)}`,
      kept_lead_id: String(body.keep),
      kept_name: named(String(body.keep)),
      merged_lead_id: gone,
      merged_name: named(gone),
      ...(body.owner_person_id === "p-priya" ? PRIYA : RAHUL),
    });
    pairs = pairs.filter(
      (item) => ![item.first.lead_id, item.second.lead_id].includes(gone),
    );
    merges = [next, ...merges];
    return { body: next };
  }
  if (act === "undo") {
    const back = merges.find((item) => item.merge_id === id)!;
    merges = merges.filter((item) => item !== back);
    return { body: { ...back, undone_at: "2026-12-23T06:00:00Z" } };
  }
  return { status: 404, body: {} };
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-23T08:00:00Z") });
  pairs = [...PAIRS];
  merges = [];
  total = null;
  sent = [];
  instead = {};
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.includes("/v1/lead-desk/")) return Response.json({});
      const request: Sent = {
        method: (init?.method ?? "GET").toUpperCase(),
        path: url.replace(/^.*\/v1\/lead-desk/, "").split("?")[0],
        body: JSON.parse(String(init?.body ?? "{}")),
      };
      sent.push(request);
      const said = answer(request);
      if (said === "never") return new Promise<Response>(() => undefined);
      if (said === "offline") throw new TypeError("Failed to fetch");
      return Response.json(said.body ?? {}, { status: said.status ?? 200 });
    }),
  );
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  window.history.replaceState(null, "", "/");
  sayWaiting("nobody", 0);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const access = (
  role: "owner" | "manager" | "member" | null = "manager",
): WorkspaceAccessValue => ({
  status: "ready",
  authenticated: true,
  context: { personId: "me", sessionId: "s", tenantId: "t" },
  workspaces: [
    {
      tenant_id: "t",
      kind: role ? "organisation" : "personal",
      name: "Fictional Homes",
      role,
      sales_xray_enabled: true,
    },
  ],
  retry: () => {},
});

const pass = (ms = 0) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

/** The number the menu shows, from the same store as the menu's row. */
function MenuNumber() {
  const count = useWaitingPairs(JSON.stringify(["me", "s", "t"]));
  return <output>{count ?? "unknown"}</output>;
}

async function show(role: Parameters<typeof access>[0] = "manager") {
  await act(async () =>
    root.render(
      <WorkspaceAccessContext.Provider value={access(role)}>
        <DuplicatesSection />
        <MenuNumber />
      </WorkspaceAccessContext.Provider>,
    ),
  );
  await pass(50);
}

const text = () => host.textContent ?? "";
const feature = (name: string) => [
  ...host.querySelectorAll<HTMLButtonElement>(
    `[data-sx-feature="settings_duplicates_${name}"]`,
  ),
];
const rows = () =>
  feature("pair_open").map((row) => row.textContent?.replace(/^[A-Z]{4}/, ""));
const click = async (node: HTMLElement | undefined) => {
  expect(node).toBeDefined();
  await act(async () => node!.click());
  await pass(50);
};
const open = async (at: number) => {
  await click(feature("pair_open")[at]);
  // The sheet ignores the tap that opened it.
  await pass(600);
};
const writes = () => sent.filter(({ method }) => method === "POST");
const menu = () => host.querySelector("output")!.textContent;

/* ---------- The list ---------- */

it("lists the pairs that wait, each with its reason in plain words", async () => {
  await show();
  expect(text()).toContain("3 to check");
  expect(rows()).toEqual([
    expect.stringContaining(
      "Asha Verma and Asha VSame phone number, similar names",
    ),
    expect.stringContaining("Kabir MalhotraSame email, but different phones"),
    expect.stringContaining("Asha V and Asha VarmaSimilar names"),
  ]);
  expect(menu()).toBe("3");
  // The last four digits belong to the comparison, not the list.
  expect(text()).not.toContain("0142");
});

it("says how many more follow the ones listed", async () => {
  total = 74;
  await show();
  expect(text()).toContain("74 to check");
  expect(text()).toContain("The 3 likeliest are here.");
});

it("stays calm when nothing waits, and looks again on a tap", async () => {
  pairs = [];
  await show();
  expect(text()).toContain("No duplicatesNew leads are checked");
  expect(text()).not.toContain("to check");
  expect(menu()).toBe("0");
  pairs = PAIRS.slice(1, 2);
  await click(feature("look_again")[0]);
  expect(writes()).toEqual([
    { method: "POST", path: "/duplicates/scan", body: {} },
  ]);
  expect(text()).toContain("1 to check");
  expect(text()).toContain("1 new");
  await click(feature("look_again")[0]);
  expect(text()).toContain("Nothing new");
  await pass(4_100);
  expect(text()).toContain("Look again");
});

it("asks a seller's or a personal workspace's server for nothing", async () => {
  await show("member");
  expect(text()).toContain("Owners and managers check duplicates");
  expect(sent).toEqual([]);
  await act(async () => root.unmount());
  root = createRoot(host);
  await show(null);
  expect(text()).toContain("Owners and managers check duplicates");
  expect(sent).toEqual([]);
});

it("shows nobody's pairs once the server says the role changed", async () => {
  instead["GET /duplicates"] = { status: 403, body: { detail: "No." } };
  await show();
  expect(text()).toContain("Owners and managers check duplicates");
  expect(feature("pair_open")).toEqual([]);
});

it("says it didn't load, and loads on Try again", async () => {
  instead["GET /duplicates"] = "offline";
  await show();
  expect(text()).toContain("Duplicates didn't load");
  instead = {};
  await click(
    [...host.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Try again"),
    ),
  );
  expect(text()).toContain("3 to check");
});

it("holds the rows' own lines open until they come, so nothing moves", async () => {
  // The lines of the first row: where each stands, and what gives its height.
  const lines = () =>
    [...host.querySelectorAll("ul li:first-child *")]
      .filter((node) =>
        [styles.row, styles.name, styles.why].some((name) =>
          node.classList.contains(name),
        ),
      )
      .map((node) => node.className);
  instead["GET /duplicates"] = "never";
  await show();
  const waiting = host.querySelector('[role="status"]')!;
  expect(waiting.className).toBe(styles.part);
  const held = lines();
  expect(held).toHaveLength(3);
  await act(async () => root.unmount());
  root = createRoot(host);
  instead = {};
  await show();
  expect(host.querySelector('[role="status"]')).toBeNull();
  expect(lines()).toEqual(held);
});

it("doesn't wait for ever on a line that never answers", async () => {
  instead["GET /duplicates"] = "never";
  await show();
  expect(host.querySelector('[role="status"]')).not.toBeNull();
  expect(text()).not.toContain("didn't load");
  await pass(8_000);
  expect(text()).toContain("Duplicates didn't load");
});

/* ---------- Two people side by side ---------- */

it("sets the two people side by side: what is the same, what differs", async () => {
  await show();
  await open(0);
  expect(text()).toContain("Same person?");
  const facts = [...host.querySelectorAll("dl > div")].map((row) => [
    row.querySelector("dt")?.textContent,
    row.querySelectorAll("dd").length,
  ]);
  // One value where both say the same, two where they differ.
  expect(facts).toEqual([
    ["Phone", 1],
    ["Stage", 1],
    ["Seller", 2],
    ["From", 1],
    ["Came in", 1],
    ["Worked", 2],
  ]);
  expect(text()).toContain("6 times");
  expect(feature("lead_open").map((link) => link.getAttribute("href"))).toEqual(
    ["/leads#lead=asha", "/leads#lead=asha-v"],
  );
});

it("says first that a pair didn't load, and loads it on Try again", async () => {
  instead[`GET /duplicates/${uuid(2)}`] = "offline";
  await show();
  await open(1);
  const failure = host.querySelector('[role="alert"]')!;
  expect(failure.textContent).toContain("This pair didn't load");
  // Above what the list already said of the two.
  const said = host.querySelector("dl")!;
  expect(
    failure.compareDocumentPosition(said) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(feature("merge")[0].disabled).toBe(true);
  instead = {};
  await click(failure.querySelector("button")!);
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(feature("merge")[0].disabled).toBe(false);
});

it("merges with one tap: the row leaves, and the merge can be taken back", async () => {
  await show();
  await open(1);
  expect(text()).toContain("Stays with Rahul Example, who worked on it lately");
  await click(feature("merge")[0]);
  expect(writes()).toEqual([
    {
      method: "POST",
      path: "/duplicates/merge",
      body: {
        command_id: expect.any(String),
        lead_ids: ["kabir", "kabir-2"],
        keep: "kabir",
      },
    },
  ]);
  await pass(500);
  expect(rows()).toHaveLength(2);
  expect(text()).toContain("2 to check");
  expect(menu()).toBe("2");
  expect(text()).toContain("Until 20 Jan");
  expect(said.notify).toHaveBeenLastCalledWith(
    expect.objectContaining({ title: "Merged into Kabir Malhotra" }),
  );
});

it("keeps the lead and the seller the manager says", async () => {
  await show();
  await open(0);
  expect(text()).toContain("Who keeps it?");
  const [rahul, priya] = feature("seller");
  expect(rahul.getAttribute("aria-pressed")).toBe("true");
  await click(priya);
  const [, second] = feature("keep");
  expect(second.textContent).toBe("Keep this");
  await click(second);
  expect(second.textContent).toBe("Stays");
  await click(feature("merge")[0]);
  expect(writes()[0].body).toMatchObject({
    keep: "asha-v",
    owner_person_id: "p-priya",
  });
});

it("takes every pair of the lead merged away off the list", async () => {
  await show();
  await open(0);
  await click(feature("merge")[0]);
  await pass(500);
  // The first pair, and the third with the same merged lead.
  expect(rows()).toEqual([expect.stringContaining("Kabir Malhotra")]);
});

it("sends one merge for two taps, and the same one after a failure", async () => {
  await show();
  await open(0);
  instead["POST /duplicates/merge"] = "never";
  await act(async () => {
    feature("merge")[0].click();
    feature("merge")[0].click();
  });
  await pass(50);
  expect(writes()).toHaveLength(1);
  expect(feature("merge")[0].textContent).toBe("Merging…");
  // No answer for 20 s: it says so, and the pair stays.
  await pass(20_000);
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(
    "Sales XRay isn't answering. Try again.",
  );
  instead = {};
  await click(feature("merge")[0]);
  const [first, second] = writes();
  expect(second.body.command_id).toBe(first.body.command_id);
  await pass(500);
  expect(rows()).toHaveLength(1);
});

it("shows the list as it is after a decision made while it looked again", async () => {
  await show();
  const answered: ((answer: Response) => void)[] = [];
  const real = window.fetch;
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
    String(input).endsWith("/duplicates/scan")
      ? new Promise<Response>((resolve) => answered.push(resolve))
      : real(input, init),
  );
  const before = list();
  await click(feature("look_again")[0]);
  expect(feature("look_again")[0].textContent).toBe("Looking…");
  await open(1);
  await click(feature("two_people")[0]);
  await pass(500);
  expect(rows()).toHaveLength(2);
  // What it found was so before the decision: the decided pair stays away.
  await act(async () => answered[0](Response.json(before)));
  await pass(50);
  expect(rows()).toHaveLength(2);
  expect(menu()).toBe("2");
});

it("counts down at once in the menu, and never says none while more wait", async () => {
  total = 74;
  pairs = PAIRS.slice(1, 2);
  await show();
  expect(menu()).toBe("74");
  await open(0);
  instead["GET /duplicates"] = "never";
  await click(feature("two_people")[0]);
  expect(menu()).toBe("73");
  await pass(500);
  // Every pair listed is decided; the rest are on their way.
  expect(text()).not.toContain("No duplicates");
  expect(host.querySelector('[role="status"]')).not.toBeNull();
});

it("offers Try again when the next ones don't come", async () => {
  pairs = [PAIRS[0]];
  total = 2;
  await show();
  await open(0);
  instead["GET /duplicates"] = "offline";
  await click(feature("two_people")[0]);
  await pass(1_000);
  expect(rows()).toEqual([]);
  expect(text()).toContain("Duplicates didn't load");
  expect(text()).not.toContain("No duplicates");
  instead = {};
  pairs = [PAIRS[1]];
  total = null;
  await click(
    host.querySelector<HTMLButtonElement>('[role="alert"] button') ?? undefined,
  );
  expect(rows()).toHaveLength(1);
  expect(text()).not.toContain("didn't load");
});

it("says they are two people, for good", async () => {
  await show();
  await open(1);
  await click(feature("two_people")[0]);
  expect(writes()).toEqual([
    {
      method: "POST",
      path: `/duplicates/${uuid(2)}/not-same`,
      body: { command_id: expect.any(String) },
    },
  ]);
  await pass(500);
  expect(text()).toContain("2 to check");
  expect(said.notify).toHaveBeenLastCalledWith(
    expect.objectContaining({ title: "Two people, won't ask again" }),
  );
});

it("takes a pair somebody else decided off the list, and says so", async () => {
  await show();
  instead[`GET /duplicates/${uuid(2)}`] = {
    status: 404,
    body: { detail: PAIR_GONE },
  };
  await open(1);
  await pass(500);
  expect(said.notify).toHaveBeenLastCalledWith(
    expect.objectContaining({ title: PAIR_GONE }),
  );
  expect(feature("merge")).toEqual([]);
  // The same when the merge itself comes second.
  const late = "One of these leads was merged already.";
  instead["POST /duplicates/merge"] = { status: 409, body: { detail: late } };
  await open(0);
  await click(feature("merge")[0]);
  await pass(500);
  expect(said.notify).toHaveBeenLastCalledWith(
    expect.objectContaining({ title: late }),
  );
});

it("opens the pair a lead's page names in the address", async () => {
  window.history.replaceState(null, "", `/settings/duplicates?pair=${uuid(2)}`);
  await show();
  expect(text()).toContain("Same person?");
  expect(text()).toContain("Same email, same name, but different phones");
  // Back and a reload find the list.
  expect(window.location.pathname).toBe("/settings/duplicates");
  expect(window.location.search).toBe("");
});

/* ---------- Taking a merge back ---------- */

it("takes a merge back with one tap, once", async () => {
  merges = [merge()];
  await show();
  expect(text()).toContain("Neha K into Neha KulkarniUntil 20 Jan");
  const back = feature("take_back")[0];
  await act(async () => {
    back.click();
    back.click();
  });
  await pass(50);
  expect(writes()).toEqual([
    {
      method: "POST",
      path: "/merges/m-1/undo",
      body: { command_id: expect.any(String) },
    },
  ]);
  await pass(500);
  expect(feature("take_back")).toEqual([]);
  expect(said.notify).toHaveBeenLastCalledWith(
    expect.objectContaining({ title: "Two leads again" }),
  );
});

it("keeps a merge listed when taking it back doesn't go through", async () => {
  merges = [merge()];
  instead["POST /merges/m-1/undo"] = "offline";
  await show();
  await click(feature("take_back")[0]);
  expect(said.notify).toHaveBeenLastCalledWith(
    expect.objectContaining({ tone: "error", title: "Not taken back" }),
  );
  instead = {};
  await click(feature("take_back")[0]);
  const [first, second] = writes();
  expect(second.body.command_id).toBe(first.body.command_id);
});

it("shows how the list stands after Merge again got no answer", async () => {
  merges = [merge()];
  await show();
  await click(feature("take_back")[0]);
  await pass(600);
  const again = said.notify.mock.calls.at(-1)![0].action;
  expect(again.label).toBe("Merge again");
  // Merged after all: only the answer never arrives.
  instead["POST /duplicates/merge"] = "never";
  merges = [merge({ merge_id: "m-2" })];
  await act(async () => again.run());
  await pass(21_000);
  expect(said.notify).toHaveBeenLastCalledWith(
    expect.objectContaining({ title: "Not merged" }),
  );
  expect(feature("take_back")).toHaveLength(1);
});

it("works with a server that doesn't list merges yet", async () => {
  instead["GET /merges"] = { status: 404, body: { detail: "Not Found" } };
  await show();
  expect(text()).toContain("3 to check");
  await open(1);
  await click(feature("merge")[0]);
  await pass(500);
  // The merge made here can be taken back here.
  expect(feature("take_back")).toHaveLength(1);
});
