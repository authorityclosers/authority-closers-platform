/**
 * Test my tags, in words: for each tag, is it on the page, did it load in a real browser,
 * when did it last hear of a lead, and the one thing that puts a fault right.
 *
 * "On page" comes from our look at the page just now. "Loaded" and "last lead" come only
 * from real visits: nobody can see a tag run without a browser, so without a visit the
 * answer is "not seen", never a guess.
 */

import { tagInfo, TAGS } from "./tag-kinds";
import type {
  SiteTags,
  TagKind,
  TagLook,
  TagNews,
  Website,
} from "./websites-client";

export type Verdict = {
  kind: TagKind;
  id: string | null;
  /** Entered here; else the page brought it by itself. */
  mine: boolean;
  /** The company's one Pixel, for a site without its own. */
  company?: true;
  tone: "good" | "fault" | "quiet";
  onPage: boolean | null;
  loadedAt: string | null;
  leadAt: string | null;
  /** What is wrong or still missing, and what to do, in one or two short sentences. */
  words: string | null;
  act: { kind: "edit"; label: string; use?: string } | { kind: "open" } | null;
};

const HOSTS: Record<TagKind, string> = {
  gtm: "www.googletagmanager.com",
  ga4: "www.googletagmanager.com",
  ads: "www.googletagmanager.com",
  meta: "connect.facebook.net",
  clarity: "www.clarity.ms",
  linkedin: "snap.licdn.com",
};

const DAY = 86_400_000;

/** The look found no working line, and no page of the site said hello today either (a line
 * that a script of the site adds is not in the page's own text). */
export const lineMissing = (site: Website, look: TagLook | null) =>
  !!look &&
  look.state !== "found" &&
  look.state !== "unreachable" &&
  !(
    site.last_seen_at &&
    Date.parse(look.looked_at) - Date.parse(site.last_seen_at) < DAY
  );

/** When it ran, while that still says something of today: not where people came to the site
 * for two days since and no visit showed it running again. */
const ranLately = (site: Website, news: TagNews | undefined) =>
  news?.loaded_at &&
  !(
    site.last_seen_at &&
    Date.parse(site.last_seen_at) - Date.parse(news.loaded_at) > 2 * DAY
  )
    ? news.loaded_at
    : null;

type Said = Pick<Verdict, "tone" | "words" | "act">;
const good: Said = { tone: "good", words: null, act: null };
const fault = (words: string, act: Verdict["act"] = null): Said => ({
  tone: "fault",
  words,
  act,
});

const notRunning = (news: TagNews | undefined): Said => ({
  tone: "quiet",
  words: news?.loaded_at
    ? `It hasn't run since ${shortAt(news.loaded_at, new Date())}.`
    : "No visit has shown it running yet.",
  act: { kind: "open" },
});

/** A tag the site starts by itself never hears of a lead from us: who tells it then. */
const startedItself = (kind: TagKind, byManager: boolean) =>
  kind === "gtm" || kind === "clarity"
    ? null
    : byManager
      ? "Tag Manager starts this one, so a trigger there has to count your leads."
      : "Your page starts this one itself, so your page has to count your leads too.";

function mineSaid(
  kind: TagKind,
  id: string,
  tags: SiteTags | undefined,
  news: TagNews | undefined,
  look: TagLook | null,
  ran: string | null,
): Said {
  const { name, more } = tagInfo(kind);
  const found = (look?.found ?? []).filter((item) => item.kind === kind);
  const same = found.filter((item) => item.tag_id === id);
  const other = found.find((item) => item.tag_id !== id);
  if (look?.unknown.includes(kind))
    return fault(
      kind === "gtm"
        ? "Google has no published container with this ID. Publish it in Tag Manager, or correct the ID."
        : "Microsoft doesn't know this project. Correct the ID.",
      { kind: "edit", label: "Correct the ID" },
    );
  if (look?.blocked.includes(kind))
    return fault(
      `Your site's security rule stops it. Ask your web person to allow ${HOSTS[kind]}.`,
    );
  if (
    same.some((item) => item.place === "page") &&
    same.some((item) => item.place === "manager")
  )
    return fault(
      "It is on the page and inside Tag Manager too, so each visit counts twice. Take one away.",
    );
  if (news?.twice)
    return fault(
      "The page loads this container twice. Take one away, or everything counts double.",
    );
  // Ours was the last to run: whatever else is written there didn't stop it.
  const ownId =
    news?.state === "own" && news.tag_id && news.tag_id !== id
      ? news.tag_id
      : same.length || (news?.state === "ours" && ran)
        ? null
        : (other?.tag_id ?? null);
  if (ownId)
    return fault(
      `${other?.place === "manager" ? "Your Tag Manager" : "The page"} already has ${ownId}, so this one stays off. Use that ID, or take it off there.`,
      { kind: "edit", label: `Use ${ownId}`, use: ownId },
    );
  const itself =
    news?.state === "own" || (news?.state !== "ours" && same.length > 0);
  if (kind === "ads" && !itself && !tags?.google_ads_label)
    return fault("Google Ads counts no leads without the conversion label.", {
      kind: "edit",
      label: "Add the label",
    });
  if (!ran) {
    if (news?.state === "blocked")
      return fault(
        `${name} didn't load in the last visit. Often an ad blocker does that: open the site without one.`,
        { kind: "open" },
      );
    if (news?.state === "waits")
      return {
        tone: "quiet",
        words: "It waits for the visitor's yes in your cookie box.",
        act: { kind: "open" },
      };
    return notRunning(news);
  }
  if (itself)
    return {
      ...good,
      words: startedItself(
        kind,
        same.some((item) => item.place === "manager"),
      ),
    };
  if (more && kind === "linkedin" && !tags?.linkedin_conversion)
    return { ...good, words: more.without };
  return good;
}

function pageSaid(
  kind: TagKind,
  ids: string[],
  news: TagNews | undefined,
  both: boolean,
  byManager: boolean,
  ran: string | null,
): Said {
  if (news?.twice)
    return fault(
      "The page loads this container twice. Take one away, or everything counts double.",
    );
  if (both)
    return fault(
      "It is on the page and inside Tag Manager too, so each visit counts twice. Take one away.",
    );
  if (ids.length > 1)
    return {
      tone: ran ? "good" : "quiet",
      words: `Two or more on this site: ${ids.slice(0, 3).join(", ")}. Each counts every visit.`,
      act: null,
    };
  if (!ran) return notRunning(news);
  if (kind === "gtm" && ids[0])
    return {
      ...good,
      words: "Add its ID here too, and we tell it of each lead.",
      act: { kind: "edit", label: `Add ${ids[0]}`, use: ids[0] },
    };
  return { ...good, words: startedItself(kind, byManager) };
}

/** Every tag of the site: the ones entered here, and the ones it brought itself. */
export function verdicts(
  site: Website,
  look: TagLook | null,
  companyPixel: string | null = null,
): Verdict[] {
  const tags = site.tags;
  const out: Verdict[] = [];
  for (const { kind, field } of TAGS) {
    const own = tags?.[field] ?? null;
    const id = own ?? (kind === "meta" ? companyPixel : null);
    const news = site.tag_news?.[kind];
    const lately = ranLately(site, news);
    const found = (look?.found ?? []).filter((item) => item.kind === kind);
    if (id) {
      const said = mineSaid(kind, id, tags, news, look, lately);
      const lineThere = !!look && !lineMissing(site, look);
      const here = found.some((item) => item.tag_id === id);
      out.push({
        kind,
        id,
        mine: true,
        ...(!own && { company: true as const }),
        ...said,
        // Without a look, a visit that saw it running says so too.
        onPage:
          !look || look.state === "unreachable"
            ? lately
              ? true
              : null
            : lineThere || here,
        loadedAt: news?.loaded_at ?? null,
        leadAt: news?.lead_at ?? null,
      });
      continue;
    }
    const ran = news?.state === "own" && lately;
    if (!found.length && !ran) continue;
    const ids = [...new Set(found.map((item) => item.tag_id))];
    if (!ids.length && news?.tag_id) ids.push(news.tag_id);
    const both = ids.some(
      (item) =>
        found.some((one) => one.tag_id === item && one.place === "page") &&
        found.some((one) => one.tag_id === item && one.place === "manager"),
    );
    out.push({
      kind,
      id: news?.tag_id ?? ids[0] ?? null,
      mine: false,
      ...pageSaid(
        kind,
        ids,
        news,
        both,
        found.some((item) => item.place === "manager"),
        lately,
      ),
      // Seen running there by a visit, even when a script of the page adds it later.
      onPage: found.length || ran ? true : null,
      loadedAt: news?.loaded_at ?? null,
      leadAt: news?.lead_at ?? null,
    });
  }
  // After a test, what needs a hand comes first.
  return look
    ? out.sort(
        (a, b) => Number(b.tone === "fault") - Number(a.tone === "fault"),
      )
    : out;
}

export function headline(
  site: Website,
  rows: Verdict[],
  look: TagLook,
): { title: string; tone: Verdict["tone"] } {
  if (lineMissing(site, look) && rows.some((row) => row.mine))
    return { title: "Your tags can't start yet", tone: "fault" };
  const faults = rows.filter((row) => row.tone === "fault").length;
  if (faults)
    return {
      title: faults === 1 ? "1 tag needs you" : `${faults} tags need you`,
      tone: "fault",
    };
  if (!rows.length) return { title: "No tags on this site", tone: "quiet" };
  const quiet = rows.filter((row) => row.tone === "quiet").length;
  if (quiet)
    return {
      title:
        quiet === rows.length
          ? "Open your site once"
          : `${rows.length - quiet} of ${rows.length} seen running`,
      tone: "quiet",
    };
  return {
    // What a visit showed, no more: whether Google or Meta counted it only they say.
    title: rows.length === 1 ? "It's running" : `All ${rows.length} running`,
    tone: "good",
  };
}

/** When a visit last said anything of this site's tags, by the server's clock; 0: never. */
export const latestNews = (site: Website) =>
  Math.max(
    0,
    ...Object.values(site.tag_news ?? {}).map((news) =>
      news?.at ? Date.parse(news.at) : 0,
    ),
  );

/** "10:42 am" today, "Yesterday", else "28 Oct": three of these sit side by side. */
export function shortAt(iso: string | null, now: Date): string | null {
  if (!iso) return null;
  const at = new Date(iso);
  const day = (value: Date) => new Date(value.toDateString()).getTime();
  const days = Math.round((day(now) - day(at)) / 86_400_000);
  if (days <= 0)
    return at.toLocaleTimeString("en-IN", {
      hour: "numeric",
      minute: "2-digit",
    });
  if (days === 1) return "Yesterday";
  return at.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
}
