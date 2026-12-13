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
 * - workspace answers are dropped when the selection changes, so no page
 *   reads data fetched for another workspace. Public config is independent.
 *
 * Nothing here decides access, progress or payment; the server answers each
 * read as usual.
 */

import { OPENING_QUERY, OPENING_WORK } from "./leads/opening";
import CAPABILITIES from "./organisation/role-capabilities.json";
import {
  PURCHASE_ROUTES,
  SHELL_ROUTES,
  SHELL_ROUTE_PATTERNS,
} from "./session-routes";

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
export const APP_CONFIG_PATH = "/v1/app/config";
export const WORKSPACE_IDENTITY_PATH = "/v1/me/workspaces";
export const WORKSPACE_DIRECTORY_PATH = "/v1/me/sales-xray-workspaces";
const SESSION = [WORKSPACE_IDENTITY_PATH, WORKSPACE_DIRECTORY_PATH];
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
    `${ACQUISITION}/submissions/summary`,
    `${ACQUISITION}/activity`,
    `${ACQUISITION}/session`,
    `${ACQUISITION}/submissions?include_owners=true&order=reports_first&include_summary=true&include_leads=true`,
  ],
  "/analysis/calls": [
    ...SESSION,
    `${ACQUISITION}/submissions?include_owners=true&order=reports_first&include_summary=true&include_leads=true`,
  ],
  "/analysis/new": [...SESSION, ...STUDIO],
  "/organisation": [
    ...SESSION,
    "/v1/organisation",
    "/v1/organisation/members",
    "/v1/organisation/activity?days=30",
  ],
  "/account": [...SESSION],
  "/prospects": [...SESSION],
  // To call's desk (leads-client.ts readDesk, all pipelines).
  "/leads": [...SESSION, "/v1/lead-desk"],
};

const LEAD_DESK = "/v1/lead-desk";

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

/** A saved call: the session, the studio's entry and allowance, the call. */
const CALL_PAGE = /^\/analysis\/calls\/([0-9a-f-]{36})$/i;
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
  const reads = Object.hasOwn(EARLY_READS, route) ? EARLY_READS[route] : [];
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
type Early = { at: number; p: Promise<Answer | null>; pending?: boolean };

/** A fresh Response for each reader, from the answer kept in memory. */
function responseOf(answer: Answer): Response {
  const empty =
    answer.status === 204 || answer.status === 205 || answer.status === 304;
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
  const directory = JSON.stringify(WORKSPACE_DIRECTORY_PATH);
  const config = JSON.stringify(APP_CONFIG_PATH);
  const session = JSON.stringify(SESSION);
  const sessionRoutes = JSON.stringify([...SHELL_ROUTES, ...PURCHASE_ROUTES]);
  const sessionPatterns = JSON.stringify(
    SHELL_ROUTE_PATTERNS.map(({ source, flags }) => [source, flags]),
  );
  const desk = JSON.stringify(LEAD_DESK);
  const viewers = JSON.stringify(TEAM_VIEWERS);
  const calmDesk = JSON.stringify(CALM_DESK);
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
  return `(function(){
    try {
      if(typeof fetch!=="function")return;
      var store=window.__sxEarly||(window.__sxEarly=Object.create(null));
      function start(url) {
        if(store[url])return;
        var init=url===${config}?{credentials:"omit"}:{
          method:"GET",credentials:"same-origin",cache:"no-store",
          redirect:"error",headers:{accept:"application/json"}
        };
        var entry={at:Date.now(),pending:true};
        entry.p=fetch(url,init).then(function(response){
          return response.text().then(function(body){
            var headers=[];
            response.headers.forEach(function(value,key){headers.push([key,value])});
            return {status:response.status,statusText:response.statusText,headers:headers,body:body};
          });
        }).catch(function(){return null}).then(function(answer){
          entry.pending=false;
          return answer;
        });
        store[url]=entry;
      }
      start(${config});
      var route=location.pathname.replace(/\\/$/,"")||"/";
      var calm=document.documentElement.getAttribute("data-ui")==="calm";
      var desk=calm?${calmDesk}:${desk};
      var call=new RegExp(${call},"i").exec(route);
      var person=new RegExp(${person},"i").exec(route);
      var table=${table};
      var reads=Object.prototype.hasOwnProperty.call(table,route)?table[route]:null;
      if(call) {
        reads=${callReadsJson}.concat(["","/transcript","/report"].map(function(suffix){
          return ${acquisition}+"/submissions/"+call[1].toLowerCase()+suffix;
        }));
      } else if(person) {
        reads=${personReadsJson};
      } else if(!reads&&(${sessionRoutes}.indexOf(route)>=0||${sessionPatterns}.some(function(x){
        return new RegExp(x[0],x[1]).test(route);
      }))) {
        reads=${session};
      }
      if(!reads)return;
      var allowed=false;
      try {allowed=localStorage.getItem(${key})==="1"} catch(e) {}
      reads.forEach(function(url){
        if(allowed||url.indexOf("/v1/me/")===0)start(url===${desk}?desk:url);
      });
      var directory=store[${directory}];
      function selectedWorkspace(answer) {
        if(!answer||answer.status!==200||store[${directory}]!==directory)return null;
        var data=JSON.parse(answer.body);
        return data&&data.workspaces&&data.workspaces.find(function(workspace){
          return workspace.tenant_id===data.selected_tenant_id;
        });
      }
      if(route==="/leads"&&directory) {
        var plain=true;
        new URLSearchParams(location.search).forEach(function(value,key){
          if(key!=="theme"&&!(key==="tab"&&value==="all")&&${JSON.stringify(OPENING_WORK)}[key]!==value)plain=false;
        });
        directory.p.then(function(answer){
          var workspace=selectedWorkspace(answer);
          if(!workspace||workspace.sales_xray_enabled!==true)return;
          var scope=${viewers}.indexOf(workspace.role)<0?"mine":"team";
          start(desk);
          if(plain)start("/v1/lead-desk/leads?scope="+scope+"&"+(calm?${JSON.stringify(CALM_OPENING_QUERY)}:${JSON.stringify(OPENING_QUERY)}));
          start("/v1/lead-desk/sides?scope="+scope+(calm?"&fresh=1":""));
        }).catch(function(){});
      }
      if(person&&directory&&allowed) {
        directory.p.then(function(answer){
          var workspace=selectedWorkspace(answer);
          if(!workspace||${viewers}.indexOf(workspace.role)<0)return;
          start("/v1/organisation/members/"+person[1].toLowerCase()+"/activity?weeks=12");
        }).catch(function(){});
      }
    } catch(e) {}
  })();`;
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
  acceptErrors = false,
): Promise<Response | null> | null {
  const early = store()?.[url];
  if (!early) return null;
  if ((init.method ?? "GET").toUpperCase() !== "GET" || init.body) return null;
  if (
    Date.now() - early.at > EARLY_READ_TTL_MS &&
    !(acceptErrors && early.pending)
  ) {
    delete store()?.[url];
    return null;
  }
  if (
    init.signal?.aborted ||
    (init.credentials === "omit" && url !== APP_CONFIG_PATH)
  )
    return null;
  // Ordinary page reads retry an early error that could now be stale.
  // Bootstrap readers handle the HTTP status themselves.
  return early.p.then((answer) =>
    answer && (acceptErrors || (answer.status >= 200 && answer.status < 300))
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
  if (early)
    for (const url of Object.keys(early))
      if (url !== APP_CONFIG_PATH) delete early[url];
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
let workspaceEpoch = 0;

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
    forgetSharedReads();
    return fetch(url, init);
  }
  const reused = init.credentials === "omit" ? undefined : shared.get(url);
  if (reused) {
    if (Date.now() < reused.until) {
      if (init.signal?.aborted) throw cancelled();
      return reused.response.clone();
    }
    shared.delete(url);
  }
  const earlyAt = store()?.[url]?.at;
  const epoch = workspaceEpoch;
  const early = takeEarlyRead(url, init, SESSION.includes(url));
  if (early) {
    const response = await early;
    if (init.signal?.aborted) throw cancelled();
    if (epoch === workspaceEpoch) {
      settleEarlyRead(url);
      if (response) {
        if (response.ok)
          shared.set(url, {
            response: response.clone(),
            until: (earlyAt ?? Date.now()) + EARLY_READ_TTL_MS,
          });
        return response;
      }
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
  workspaceEpoch++;
  shared.clear();
  inFlight.clear();
}
