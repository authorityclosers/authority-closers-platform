/**
 * The Websites card's API (/v1/lead-desk/websites, lead_desk/websites_http.py): the
 * organisation's one line of script, and each site and landing page it is on.
 */

import { LeadsError } from "../leads-client";

const API = "/v1/lead-desk/websites";

export type WebsitePage = {
  path: string;
  title: string | null;
  views: number;
  forms: number;
  fills: number;
  leads: number;
  blocked: number;
  /** Form fills per view, 0 to 1; null without views. */
  rate: number | null;
  last_day: string;
};

export type WebsiteStatus = "active" | "paused";

/** A site's own tracking codes: IDs only, null until someone enters one. */
export type SiteTags = {
  meta_pixel: string | null;
  google_analytics: string | null;
  google_ads: string | null;
  google_ads_label: string | null;
  /** Absent from a server that doesn't keep them yet. */
  google_tag_manager?: string | null;
  clarity?: string | null;
  linkedin?: string | null;
  linkedin_conversion?: string | null;
};

export type TagKind = "gtm" | "meta" | "ga4" | "ads" | "clarity" | "linkedin";

/** What this site's own visits last said of one tag (lead_desk/website_tags.py). */
export type TagNews = {
  /** Runs from our line, runs from the page itself, waits for a yes, or never loaded. */
  state: "ours" | "own" | "waits" | "blocked";
  at: string | null;
  tag_id: string | null;
  loaded_at: string | null;
  lead_at: string | null;
  twice: boolean;
};

/** One look at the site's page: each tag written there or in its Tag Manager. */
export type TagLook = {
  host: string;
  /** The page that was read. */
  page?: string | null;
  state: "found" | "no_line" | "other_key" | "blocked" | "unreachable";
  tag_manager: boolean;
  platform: string | null;
  found: { kind: TagKind; tag_id: string; place: "page" | "manager" }[];
  blocked: TagKind[];
  unknown: TagKind[];
  looked_at: string;
};

export type Website = {
  site_id: string;
  host: string;
  label: string;
  status: WebsiteStatus;
  platform: string | null;
  added: "person" | "seen";
  first_seen_at: string | null;
  last_seen_at: string | null;
  last_page: string | null;
  last_lead_at: string | null;
  /** A computer's own address or a test name: its leads are test data. */
  test: boolean;
  views: number;
  forms: number;
  fills: number;
  leads: number;
  blocked: number;
  rate: number | null;
  pages: WebsitePage[];
  /** Absent from a server that doesn't keep them yet. */
  tags?: SiteTags;
  tag_news?: Partial<Record<TagKind, TagNews>>;
};

/** What one look at the site's own page found (lead_desk/website_check.py). */
export type SiteCheck = {
  host: string;
  state: "found" | "no_line" | "other_key" | "blocked" | "unreachable";
  platform: string | null;
  tag_manager: boolean;
};

export type Websites = {
  on: boolean;
  /** Null until someone starts (Add website): a read never makes the key. */
  key: string | null;
  script_url: string;
  snippet: string | null;
  period_days: number;
  sites: Website[];
  views: number;
  leads: number;
  rate: number | null;
  now: string;
  /** The Pixel a site without one of its own takes (Is tracking working?). */
  company_pixel?: string | null;
};

async function call<T>(path = "", init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API}${path}`, {
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      ...init,
      headers: {
        accept: "application/json",
        ...(init.body ? { "content-type": "application/json" } : {}),
        ...(init.headers ?? {}),
      },
    });
  } catch {
    throw new LeadsError("Sales XRay isn't answering. Try again.", 0);
  }
  if (!response.ok) {
    let detail: string | undefined;
    try {
      const body = (await response.json()) as { detail?: unknown };
      if (typeof body.detail === "string") detail = body.detail;
    } catch {
      /* no body */
    }
    throw new LeadsError(
      detail ?? "That didn't work. Try again.",
      response.status,
    );
  }
  return (await response.json()) as T;
}

/** The card's answer, checked for the few fields it draws from; anything else is no answer. */
export function websitesFrom(raw: unknown): Websites {
  const body = raw as Partial<Websites> | null;
  if (
    !body ||
    !Array.isArray(body.sites) ||
    typeof body.script_url !== "string" ||
    typeof body.now !== "string" ||
    body.sites.some(
      (site) =>
        !site ||
        typeof site.site_id !== "string" ||
        typeof site.host !== "string" ||
        !Array.isArray(site.pages),
    )
  )
    throw new LeadsError("Websites didn't load. Try again.", 0);
  return body as Websites;
}

const websitesCall = async (path = "", init: RequestInit = {}) =>
  websitesFrom(await call<unknown>(path, init));

export const readWebsites = () => websitesCall();
export const startWebsites = () => websitesCall("/start", { method: "POST" });
export const addWebsite = (address: string) =>
  websitesCall("", { method: "POST", body: JSON.stringify({ address }) });
export const setWebsiteStatus = (siteId: string, status: WebsiteStatus) =>
  websitesCall(`/${encodeURIComponent(siteId)}/status`, {
    method: "POST",
    body: JSON.stringify({ status }),
  });
export const removeWebsite = (siteId: string) =>
  websitesCall(`/${encodeURIComponent(siteId)}`, { method: "DELETE" });
/** Only the tags named change; the others stay as they are kept. */
export const saveWebsiteTags = (siteId: string, tags: Partial<SiteTags>) =>
  websitesCall(`/${encodeURIComponent(siteId)}/tags`, {
    method: "PUT",
    body: JSON.stringify(tags),
  });
export const lookAtTags = (siteId: string) =>
  call<TagLook>(`/${encodeURIComponent(siteId)}/tags/look`, { method: "POST" });
export const checkWebsite = (address: string) =>
  call<SiteCheck>("/check", {
    method: "POST",
    body: JSON.stringify({ address }),
  });
export const newWebsiteKey = () => websitesCall("/key", { method: "POST" });
export const sendWebsiteTestLead = (siteId: string) =>
  call<{ lead_id: string | null }>(`/${encodeURIComponent(siteId)}/test`, {
    method: "POST",
  });

/** "3.2%" from a 0-1 share; a dash when there were no visits. */
export function percent(rate: number | null): string {
  if (rate === null) return "–";
  const value = rate * 100;
  return `${value >= 10 || value === 0 ? Math.round(value) : value.toFixed(1)}%`;
}

/** "10:42" today, "Yesterday 10:42", else "28 Oct". */
export function seenAt(iso: string, now: Date = new Date()): string {
  const at = new Date(iso);
  const time = at.toLocaleTimeString("en-IN", {
    hour: "numeric",
    minute: "2-digit",
  });
  const days = Math.floor(
    (new Date(now.toDateString()).getTime() -
      new Date(at.toDateString()).getTime()) /
      86_400_000,
  );
  if (days <= 0) return time;
  if (days === 1) return `Yesterday ${time}`;
  return at.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
}

export const PLATFORM_NAMES: Record<string, string> = {
  wordpress: "WordPress",
  elementor: "Elementor",
  webflow: "Webflow",
  framer: "Framer",
  wix: "Wix",
  squarespace: "Squarespace",
  shopify: "Shopify",
  hubspot: "HubSpot",
  nextjs: "Next.js",
};

/** One plain line under a site's name: its state, when it was last seen, its forms. */
export function siteLine(site: Website, now: Date = new Date()): string {
  if (site.status === "paused") return "Paused · its forms add no leads";
  if (!site.last_seen_at) return "Waiting for the first visit";
  const forms =
    site.forms === 0
      ? "no lead forms seen yet"
      : `${site.forms} lead form${site.forms === 1 ? "" : "s"}`;
  return `Live · seen ${seenAt(site.last_seen_at, now)} · ${forms}`;
}
