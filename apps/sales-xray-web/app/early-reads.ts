/**
 * Early reads (owner, 11 Oct: pages load fast, no client waterfalls).
 *
 * A full page load used to wait for the JavaScript, then the session check
 * (two reads, one after the other), then the page's own reads: three round
 * trips after the app had already started. A small inline script now starts
 * those GETs while the HTML is still being read, and the app's normal read
 * helpers take the answers instead of asking again.
 *
 * Rules that keep this safe:
 * - GETs only, fixed paths per page, same-origin with the browser's own
 *   cookies (exactly what the page would send a moment later);
 * - an answer is used within EARLY_READ_TTL_MS of the page load, and by the
 *   first reader that is not cancelled (React's development double mount
 *   cancels the first one, which leaves the answer for the second);
 * - every early answer is dropped when the workspace selection changes, so
 *   no page reads data fetched for another workspace.
 *
 * Nothing here decides access, progress or payment; the server answers each
 * read as usual.
 */

import { OPENING_QUERY, OPENING_WORK } from "./leads/opening";
import CAPABILITIES from "./organisation/role-capabilities.json";

export const EARLY_READ_TTL_MS = 10_000;

/**
 * Conversation reads start early only after this device has seen the
 * selected workspace with Sales Xray on (localStorage, so the phone app's
 * next launch starts them too: owner bug #67, 29 Oct 2026). A first visit, a
 * switch to another workspace, signing out, or a workspace without Sales
 * Xray: only the session reads start early, and the page asks for the rest
 * itself.
 */
export const EARLY_CONVERSATION_KEY = "sx.early.conversation";

const EARLY_SESSION_ONLY = (url: string) => url.startsWith("/v1/me/");

/** Remember (or forget) that conversation reads may start early here. */
export function allowEarlyConversationReads(allowed: boolean) {
  try {
    if (allowed) window.localStorage.setItem(EARLY_CONVERSATION_KEY, "1");
    else window.localStorage.removeItem(EARLY_CONVERSATION_KEY);
  } catch {
    // Storage refused: the page simply reads as before.
  }
}

const ACQUISITION = "/v1/conversation/acquisition";
const SESSION = ["/v1/me/workspaces", "/v1/me/sales-xray-workspaces"];
const STUDIO = [
  `${ACQUISITION}/entry`,
  `${ACQUISITION}/upload-policy`,
  `${ACQUISITION}/session`,
  `${ACQUISITION}/availability`,
];

/** The reads each page makes as soon as it mounts (exact URLs). */
export const EARLY_READS: Readonly<Record<string, readonly string[]>> = {
  "/dashboard": [
    ...SESSION,
    `${ACQUISITION}/submissions?include_owners=true&order=reports_first&include_summary=true&include_leads=true`,
  ],
  // The list's newest page (report-rows.ts reportsListPath; the test keeps
  // them equal).
  "/analysis/calls": [
    ...SESSION,
    `${ACQUISITION}/submissions?order=newest&limit=100&include_summary=true&include_leads=true&include_owners=true&include_kind=true&include_saved=true&include_report=true`,
  ],
  "/analysis/new": [...SESSION, ...STUDIO],
  "/organisation": [
    ...SESSION,
    "/v1/organisation",
    "/v1/organisation/members",
    "/v1/organisation/activity?days=30",
  ],
  // These show nothing kept on the device until the session is confirmed
  // (shell/last-answer.ts), so that check starts before the app has.
  "/chats": [...SESSION],
  "/leads/notes": [...SESSION],
  "/settings/team": [...SESSION],
  "/settings/organisation": [...SESSION],
  "/account": [...SESSION],
  "/prospects": [...SESSION],
  // To call's desk (leads-client.ts readDesk, all pipelines).
  "/leads": [...SESSION, "/v1/lead-desk"],
};

const DIRECTORY = SESSION[1];
const LEAD_DESK = "/v1/lead-desk";

/**
 * An organisation's Home reads the desk first and most of its numbers after it
 * (dashboard/sales-home.tsx). The inline script starts it at once where the
 * access this device kept names an organisation (last-access.ts: this key, for
 * a day; the test keeps them equal), else as soon as the directory names one.
 * A personal account has no desk, so none is asked for it.
 */
const KEPT_ACCESS = "sx.last-access";
const KEPT_ACCESS_MS = 24 * 60 * 60 * 1000;

/**
 * The opening stage's first page as the list asks for it on a plain /leads entry
 * (leads-client.ts readLeads): the team's for whoever sees the team (owners,
 * admins, managers and Viewers), a seller's own otherwise. The inline script starts it as soon as the
 * directory names the role, not after the app has started (owner bug #67).
 */
export const earlyLeadsList = (role: string | null | undefined, calm = false) =>
  `/v1/lead-desk/leads?scope=${
    role && TEAM_VIEWERS.includes(role) ? "team" : "mine"
  }&${calm ? CALM_OPENING_QUERY : OPENING_QUERY}`;

/**
 * Both sides' numbers as the page asks for them (leads-client.ts readSides,
 * side-numbers.ts): the team's for whoever sees the team, a seller's own
 * otherwise; fresh leads only in the new desktop layout. The rows wait a
 * moment for them on a first visit, so the inline script starts them beside
 * the desk instead of the page asking once it has started (13 Dec 2026).
 */
export const earlySides = (role: string | null | undefined, calm = false) =>
  `/v1/lead-desk/sides?scope=${
    role && TEAM_VIEWERS.includes(role) ? "team" : "mine"
  }${calm ? "&fresh=1" : ""}`;

/**
 * The new desktop layout (html[data-ui="calm"], set before the first paint by
 * shell-store.ts desktopUiInitScript) asks for fresh leads only (?fresh=1,
 * Older leads): the desk as /v1/lead-desk?fresh=1, the list with fresh=1
 * between side and view (leads-client.ts moreParams' order). The early reads
 * ask the same, so the page takes them instead of asking twice.
 */
const CALM_OPENING_QUERY = OPENING_QUERY.replace("&view=", "&fresh=1&view=");
const CALM_DESK = "/v1/lead-desk?fresh=1";
/** The desk's address as the page asks for it, in either layout. */
export const earlyDesk = (calm = false) => (calm ? CALM_DESK : LEAD_DESK);
/** The layout the pre-paint script chose for this page. */
const calmNow = () =>
  typeof document !== "undefined" &&
  document.documentElement.getAttribute("data-ui") === "calm";

/** A saved call, or its story: the session, the studio's entry and allowance, the call. */
const CALL_PAGE = /^\/analysis\/calls\/([0-9a-f-]{36})(?:\/story)?$/i;
const CALL_READS = [
  ...SESSION,
  `${ACQUISITION}/entry`,
  `${ACQUISITION}/session`,
  // How this workspace's Report shows a call (report settings version).
  `${ACQUISITION}/report-settings`,
];

/**
 * A saved call's own reads: the call, then (when it has a report, which the
 * page learns from the call) its transcript and report. Asked together; for
 * a call without a report the last two simply go unused.
 */
const callReads = (id: string) => [
  `${ACQUISITION}/submissions/${id}`,
  `${ACQUISITION}/submissions/${id}/transcript`,
  `${ACQUISITION}/submissions/${id}/report`,
];

/**
 * A person's profile: the directory, then that person's twelve weeks
 * (person-data.ts PERSON_WEEKS; the test keeps them equal), started by the
 * inline script only once the directory says the viewer sees the team
 * (roles.ts team.view). A seller's page reads for itself after start, so no
 * early read is refused (ux-audit, 31 Oct 2026: a 404 on every visit).
 */
const PERSON_PAGE = /^\/organisation\/people\/([0-9a-f-]{36})$/i;
const PERSON_READS = [...SESSION, "/v1/organisation/members"];
export const earlyPersonWeeks = (id: string) =>
  `/v1/organisation/members/${id.toLowerCase()}/activity?weeks=12`;
/** The roles that see a teammate's page (the server's capability map). */
const TEAM_VIEWERS = Object.entries(
  CAPABILITIES as Record<string, readonly string[]>,
)
  .filter(([, capabilities]) => capabilities.includes("team.view"))
  .map(([role]) => role);

/** The early reads for an address (trailing slash ignored), or none. */
export function earlyReadsFor(
  pathname: string,
  calm = false,
): readonly string[] {
  const route = pathname.replace(/\/$/, "") || "/";
  const call = CALL_PAGE.exec(route)?.[1];
  if (call) return [...CALL_READS, ...callReads(call.toLowerCase())];
  const person = PERSON_PAGE.exec(route)?.[1];
  if (person) return PERSON_READS;
  const reads = EARLY_READS[route] ?? [];
  return calm
    ? reads.map((url) => (url === LEAD_DESK ? CALM_DESK : url))
    : reads;
}

/**
 * An early answer, read at once (an unread body keeps the request open in
 * the browser, so a page that never uses it would never go network-idle).
 */
type Answer = {
  status: number;
  statusText: string;
  headers: [string, string][];
  body: string;
};
type Early = { at: number; p: Promise<Answer | null> };

/** A fresh Response for each reader, from the answer kept in memory. */
function responseOf(answer: Answer): Response {
  const empty = answer.status === 204 || answer.status === 304;
  return new Response(empty ? null : answer.body, {
    status: answer.status,
    statusText: answer.statusText,
    headers: answer.headers,
  });
}
type EarlyStore = Record<string, Early>;
type EarlyWindow = Window & { __sxEarly?: EarlyStore };

/**
 * The inline script for the root layout: it starts this page's reads and
 * keeps the pending answers on window.__sxEarly. Failures are swallowed;
 * the app then simply reads as before.
 */
export function earlyReadsScript(): string {
  const table = JSON.stringify(EARLY_READS);
  const call = JSON.stringify(CALL_PAGE.source);
  const callReadsJson = JSON.stringify(CALL_READS);
  const person = JSON.stringify(PERSON_PAGE.source);
  const personReadsJson = JSON.stringify(PERSON_READS);
  const acquisition = JSON.stringify(ACQUISITION);
  const key = JSON.stringify(EARLY_CONVERSATION_KEY);
  const directory = JSON.stringify(DIRECTORY);
  const desk = JSON.stringify(LEAD_DESK);
  const viewers = JSON.stringify(TEAM_VIEWERS);
  const calmDesk = JSON.stringify(CALM_DESK);
  const keptAccess = JSON.stringify(KEPT_ACCESS);
  // Leads, even on this device's first visit: once the directory says Sales
  // Xray is on for the selected workspace, the desk and, on a plain entry (no
  // filter but All leads' own), All leads' first page (earlyLeadsList), unless
  // the early reads were dropped meanwhile (a workspace change, a sign-out).
  // A person's page: their twelve weeks once the directory says this role sees
  // the team (earlyPersonWeeks); a seller's page reads for itself.
  // The new desktop layout (html[data-ui="calm"]) asks for fresh leads only:
  // the desk and the list with fresh=1, as the page does (earlyDesk).
  // The sides' numbers too, on any Leads entry (earlySides): the first rows
  // wait a moment for them.
  // Home, for an organisation: the desk, from the kept access or the directory
  // (KEPT_ACCESS). A desk already started here is never started again.
  return `(function(){try{if(typeof fetch!=="function"||document.documentElement.hasAttribute("data-sx-company")||document.documentElement.hasAttribute("data-sx-wait-logout"))return;var t=${table},r=location.pathname.replace(/\\/$/,"")||"/",c=document.documentElement.getAttribute("data-ui")==="calm",k=c?${calmDesk}:${desk},m=new RegExp(${call},"i").exec(r),p,l=m?${callReadsJson}.concat(["","/transcript","/report"].map(function(x){return ${acquisition}+"/submissions/"+m[1].toLowerCase()+x})):(p=new RegExp(${person},"i").exec(r))?${personReadsJson}:t[r];if(!l||!l.length)return;l=l.map(function(u){return u===${desk}?k:u});var ok=false;try{ok=localStorage.getItem(${key})==="1"}catch(e){}if(!ok)l=l.filter(function(u){return u.indexOf("/v1/me/")===0});var s=window.__sxEarly={},a=Date.now(),g=function(u,at){s[u]={at:at,p:fetch(u,{method:"GET",credentials:"same-origin",cache:"no-store",redirect:"error",headers:{accept:"application/json"}}).then(function(r){return r.text().then(function(b){var h=[];r.headers.forEach(function(v,k){h.push([k,v])});return{status:r.status,statusText:r.statusText,headers:h,body:b}})}).catch(function(){return null})}};l.forEach(function(u){if(!s[u])g(u,a)});var h=r==="/dashboard",n=function(j){return j&&j.workspaces&&j.workspaces.filter(function(i){return i.tenant_id===j.selected_tenant_id&&i.sales_xray_enabled===true&&(!h||i.kind==="organisation")})[0]};if(h&&ok)try{var e=JSON.parse(localStorage.getItem(${keptAccess}));if(a-e.at<${KEPT_ACCESS_MS}&&n(e.choices))g(k,a)}catch(e){}var b=!!s[k],q=true,d=s[${directory}];new URLSearchParams(location.search).forEach(function(v,k){if(k!=="theme"&&!(k==="tab"&&v==="all")&&${JSON.stringify(OPENING_WORK)}[k]!==v)q=false});if((h||r==="/leads")&&d)d.p.then(function(x){var w=n(x&&x.status===200?JSON.parse(x.body):null),u;if(!w||s[${directory}]!==d)return;if(!b)g(k,Date.now());if(h)return;u="/v1/lead-desk/leads?scope="+(${viewers}.indexOf(w.role)<0?"mine":"team")+"&"+(c?${JSON.stringify(CALM_OPENING_QUERY)}:${JSON.stringify(OPENING_QUERY)});if(q&&!s[u])g(u,Date.now());u="/v1/lead-desk/sides?scope="+(${viewers}.indexOf(w.role)<0?"mine":"team")+(c?"&fresh=1":"");if(!s[u])g(u,Date.now())}).catch(function(){});if(p&&d&&ok)d.p.then(function(x){var j=x&&x.status===200?JSON.parse(x.body):null,w=j&&j.workspaces&&j.workspaces.filter(function(i){return i.tenant_id===j.selected_tenant_id})[0],u;if(!w||${viewers}.indexOf(w.role)<0||s[${directory}]!==d)return;u="/v1/organisation/members/"+p[1].toLowerCase()+"/activity?weeks=12";if(!s[u])g(u,Date.now())}).catch(function(){})}catch(e){}})();`;
}

function store(): EarlyStore | null {
  if (typeof window === "undefined") return null;
  return (window as EarlyWindow).__sxEarly ?? null;
}

/**
 * Starts an app address's own reads now, the way the inline script does on
 * a full page load, for a tab being pressed (owner, 20 Oct: "loaded
 * intelligently beforehand"). The page then finds its first answers on the
 * way. The session reads are left out (the app already holds the session),
 * and the same rules apply: GETs only, only once conversation reads are
 * allowed here, and an answer still fresh is not asked for again.
 */
export function startEarlyReads(pathname: string) {
  if (typeof window === "undefined" || typeof fetch !== "function") return;
  let allowed = false;
  try {
    allowed = window.localStorage.getItem(EARLY_CONVERSATION_KEY) === "1";
  } catch {
    // Storage refused: the page reads for itself.
  }
  if (!allowed) return;
  const urls = earlyReadsFor(pathname, calmNow()).filter(
    (url) => !EARLY_SESSION_ONLY(url),
  );
  if (!urls.length) return;
  const early = ((window as EarlyWindow).__sxEarly ??= {});
  const at = Date.now();
  for (const url of urls) {
    const known = early[url];
    if (known && at - known.at <= EARLY_READ_TTL_MS) continue;
    early[url] = {
      at,
      p: fetch(url, {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        headers: { accept: "application/json" },
      })
        .then(async (response): Promise<Answer> => {
          const headers: [string, string][] = [];
          response.headers.forEach((value, key) => headers.push([key, value]));
          return {
            status: response.status,
            statusText: response.statusText,
            headers,
            body: await response.text(),
          };
        })
        .catch(() => null),
    };
  }
}

/**
 * The early answer for a GET of this URL, as a fresh copy, or null (none,
 * expired, not a plain GET, or already cancelled). The caller still owns
 * every check it makes on a response.
 */
export function takeEarlyRead(
  url: string,
  init: RequestInit = {},
): Promise<Response | null> | null {
  const early = store()?.[url];
  if (!early) return null;
  if ((init.method ?? "GET").toUpperCase() !== "GET" || init.body) return null;
  if (Date.now() - early.at > EARLY_READ_TTL_MS) {
    delete store()?.[url];
    return null;
  }
  if (init.signal?.aborted) return null;
  // Only a success is served: an early "not ready" or error answer may be
  // stale by the time a later reader asks (a call that finished meanwhile).
  return early.p.then((answer) =>
    answer && answer.status >= 200 && answer.status < 300
      ? responseOf(answer)
      : null,
  );
}

/** The reader got its answer (not cancelled): later reads ask the server. */
export function settleEarlyRead(url: string) {
  const early = store();
  if (early) delete early[url];
}

/**
 * Forget every early answer: the workspace selection or the person changed
 * (a sign-in on the page, a sign-out), so none of them is current any more.
 */
export function dropEarlyReads() {
  const early = store();
  if (early) for (const url of Object.keys(early)) delete early[url];
  forgetSharedReads();
}

/** Only the session reads (for tests and the script's own rule). */
export const sessionOnly = (urls: readonly string[]) =>
  urls.filter(EARLY_SESSION_ONLY);

/**
 * The page's early answers go to every reader on the page, not just the
 * first (24 Oct 2026: at the start Home's frame and its panels read the same
 * call summary, allowance and activity, and the second reader went to the
 * server again; on a busy server every extra read waits behind the person's
 * others). Within the early read's lifetime (EARLY_READ_TTL_MS from page
 * load) each later reader gets its own copy. A write, a workspace change or
 * a person change forgets them, so nothing read before is served after.
 */
type Shared = { response: Response; until: number };
const shared = new Map<string, Shared>();

const cancelled = () =>
  new DOMException("The read was cancelled.", "AbortError");

/**
 * fetch() for a GET, served from the early answer when there is one. The
 * early answer is settled only for a reader that was not cancelled, then
 * shared with the page's other readers for the rest of its lifetime.
 */
export async function earlyFetch(
  url: string,
  init: RequestInit = {},
  /** False: never share a read already on its way (a fresh look). */
  share = true,
): Promise<Response> {
  const plain = (init.method ?? "GET").toUpperCase() === "GET" && !init.body;
  // A write may change what was read: nothing shared is served after it.
  if (!plain) {
    shared.clear();
    inFlight.clear();
    return fetch(url, init);
  }
  const reused = shared.get(url);
  if (reused) {
    if (Date.now() < reused.until) {
      if (init.signal?.aborted) throw cancelled();
      return reused.response.clone();
    }
    shared.delete(url);
  }
  const earlyAt = store()?.[url]?.at;
  const early = takeEarlyRead(url, init);
  if (early) {
    const response = await early;
    if (init.signal?.aborted) throw cancelled();
    settleEarlyRead(url);
    if (response) {
      shared.set(url, {
        response: response.clone(),
        until: (earlyAt ?? Date.now()) + EARLY_READ_TTL_MS,
      });
      return response;
    }
  }
  return share ? together(url, init) : fetch(url, init);
}

/**
 * The same GET asked again while the first is still on its way shares that
 * one read (owner, 12 Dec 2026: a cold open on a Redmi asked the stages three
 * times and the team, the sides and the session twice each, all at once).
 * Each reader gets its own copy and its own cancel. The first reader's read
 * is the read (its own signal and options); if it is cancelled, the readers
 * still waiting ask again. A write, a workspace change or a person change
 * starts afresh, as for the early answers.
 */
type Reader = {
  init: RequestInit;
  resolve: (response: Response) => void;
  reject: (reason: unknown) => void;
};
type InFlight = { readers: Reader[]; owner: AbortSignal | undefined };
const inFlight = new Map<string, InFlight>();

function together(url: string, init: RequestInit): Promise<Response> {
  const owner = init.signal ?? undefined;
  // Already cancelled: exactly what fetch says to that.
  if (owner?.aborted) return fetch(url, init);
  const key = `${init.credentials ?? ""} ${url}`;
  const known = inFlight.get(key);
  if (known) return join(known, init);
  // The first reader's read is the read itself, exactly as it asked for it.
  const entry: InFlight = { readers: [], owner };
  inFlight.set(key, entry);
  const done = () => {
    if (inFlight.get(key) === entry) inFlight.delete(key);
  };
  // Its reader left: nobody new joins a read that is being cancelled.
  owner?.addEventListener("abort", done, { once: true });
  let asking: Promise<Response>;
  try {
    asking = fetch(url, init);
  } catch (reason) {
    done();
    return Promise.reject(reason);
  }
  // Not a read at all (a stand-in fetch): nothing to share.
  if (
    typeof (asking as Partial<Promise<Response>> | undefined)?.then !==
    "function"
  ) {
    done();
    return Promise.resolve(asking);
  }
  // Registered before the first reader's own wait, so every other reader
  // has its copy before the first one reads the body.
  asking.then(
    (response) => {
      done();
      for (const reader of entry.readers.splice(0))
        reader.resolve(response.clone());
    },
    (reason: unknown) => {
      done();
      for (const reader of entry.readers.splice(0)) {
        // The first reader left and took the read with it: the others,
        // still waiting, ask again.
        if (owner?.aborted && !reader.init.signal?.aborted)
          together(url, reader.init).then(reader.resolve, reader.reject);
        else reader.reject(reason);
      }
    },
  );
  return asking;
}

/** Wait for a read already on its way; leave it on this reader's cancel. */
function join(entry: InFlight, init: RequestInit): Promise<Response> {
  const { signal } = init;
  return new Promise<Response>((resolve, reject) => {
    const leave = () => {
      const at = entry.readers.indexOf(reader);
      if (at >= 0) entry.readers.splice(at, 1);
      reject(signal?.reason ?? cancelled());
    };
    const reader: Reader = {
      init,
      resolve: (response) => {
        signal?.removeEventListener("abort", leave);
        resolve(response);
      },
      reject: (reason) => {
        signal?.removeEventListener("abort", leave);
        reject(reason);
      },
    };
    signal?.addEventListener("abort", leave, { once: true });
    entry.readers.push(reader);
  });
}

/** A write was sent: reads after it ask the server (also for tests). */
export function forgetSharedReads() {
  shared.clear();
  inFlight.clear();
}
