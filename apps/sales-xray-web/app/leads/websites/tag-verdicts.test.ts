import { expect, it } from "vitest";

import { codeProblem, idInside } from "./tag-kinds";
import { headline, latestNews, shortAt, verdicts } from "./tag-verdicts";
import type {
  SiteTags,
  TagKind,
  TagLook,
  TagNews,
  Website,
} from "./websites-client";

const NOW = "2026-12-26T05:12:00.000Z";
const OLD = "2026-12-20T05:12:00.000Z";
const NONE: SiteTags = {
  meta_pixel: null,
  google_analytics: null,
  google_ads: null,
  google_ads_label: null,
};
const news = (extra: Partial<TagNews> = {}): TagNews => ({
  state: "ours",
  at: NOW,
  tag_id: null,
  loaded_at: NOW,
  lead_at: null,
  twice: false,
  ...extra,
});
const never = { loaded_at: null } as const;
const site = (
  tags: Partial<SiteTags>,
  tag_news: Partial<Record<TagKind, TagNews>> = {},
  last_seen_at: string | null = NOW,
) => ({ tags: { ...NONE, ...tags }, tag_news, last_seen_at }) as Website;
const look = (extra: Partial<TagLook> = {}): TagLook => ({
  host: "fictionalclinic.example.com",
  state: "found",
  tag_manager: false,
  platform: null,
  found: [],
  blocked: [],
  unknown: [],
  looked_at: NOW,
  ...extra,
});
const GTM = { google_tag_manager: "GTM-FICT123" };
const GA = { google_analytics: "G-FICT123456" };

it("works only when a real visit showed it running", () => {
  const [row] = verdicts(site(GTM), look());
  expect(row).toMatchObject({ tone: "quiet", onPage: true, loadedAt: null });
  expect(row.words).toBe("No visit has shown it running yet.");
  const good = site(GTM, { gtm: news({ lead_at: NOW }) });
  const rows = verdicts(good, look());
  expect(rows[0]).toMatchObject({ tone: "good", words: null, leadAt: NOW });
  expect(headline(good, rows, look())).toEqual({
    title: "It's running",
    tone: "good",
  });
});

it("one fault, one repair", () => {
  const first = (tags: Partial<SiteTags>, extra: Partial<TagLook>, said = {}) =>
    verdicts(site(tags, said), look(extra))[0];
  expect(first(GTM, { unknown: ["gtm"] })).toMatchObject({
    tone: "fault",
    act: { kind: "edit" },
  });
  expect(first(GTM, { blocked: ["gtm"] }).words).toContain(
    "www.googletagmanager.com",
  );
  expect(
    first(GA, {
      found: [{ kind: "ga4", tag_id: "G-OTHER12345", place: "manager" }],
    }),
  ).toMatchObject({
    words: expect.stringContaining("Your Tag Manager already has G-OTHER12345"),
    act: { use: "G-OTHER12345" },
  });
  expect(
    first(GA, {
      found: [
        { kind: "ga4", tag_id: "G-FICT123456", place: "page" },
        { kind: "ga4", tag_id: "G-FICT123456", place: "manager" },
      ],
    }).words,
  ).toContain("counts twice");
  expect(
    first({ google_ads: "AW-123456789" }, {}, { ads: news() }).act,
  ).toEqual({ kind: "edit", label: "Add the label" });
  expect(
    first(GA, {}, { ga4: news({ state: "blocked", ...never }) }).words,
  ).toContain("ad blocker");
  // One visitor's ad blocker is no fault of a tag that ran for others.
  expect(first(GA, {}, { ga4: news({ state: "blocked" }) }).tone).toBe("good");
  expect(first(GTM, {}, { gtm: news({ twice: true }) }).tone).toBe("fault");
  expect(
    first(GTM, {}, { gtm: news({ state: "waits", ...never }) }).words,
  ).toContain("cookie box");
});

it("a tag that stopped is no longer running, however well it ran before", () => {
  const first = (said: Partial<TagNews>, seen = NOW) =>
    verdicts(
      site(GA, { ga4: news({ loaded_at: OLD, ...said }) }, seen),
      look(),
    )[0];
  expect(first({})).toMatchObject({
    tone: "quiet",
    words: expect.stringMatching(/^It hasn't run since /),
  });
  expect(first({ state: "blocked" })).toMatchObject({
    tone: "fault",
    words: expect.stringContaining("ad blocker"),
  });
  expect(first({ state: "waits" }).words).toContain("cookie box");
  // Nobody came since: nothing says that it stopped.
  expect(first({}, OLD).tone).toBe("good");
  // One the page brought itself, now gone from it: no row at all.
  const own = site({}, { ga4: news({ state: "own", loaded_at: OLD }) });
  expect(verdicts(own, look())).toEqual([]);
});

it("a tag Tag Manager carries under the same ID is no fault", () => {
  const found: TagLook["found"] = [
    { kind: "ga4", tag_id: "G-FICT123456", place: "manager" },
  ];
  const [row] = verdicts(
    site(GA, { ga4: news({ state: "own", tag_id: "G-FICT123456" }) }),
    look({ found }),
  );
  expect(row.tone).toBe("good");
  expect(row.words).toContain("a trigger there has to count your leads");
});

it("a tag the page starts itself never hears of a lead from us, and says so", () => {
  const pixel = "123456789012345";
  const own = { meta: news({ state: "own", tag_id: pixel }) };
  const words = "your page has to count your leads";
  // Entered here with the same ID, and not entered at all.
  expect(verdicts(site({ meta_pixel: pixel }, own), look())[0]).toMatchObject({
    tone: "good",
    words: expect.stringContaining(words),
  });
  expect(verdicts(site({}, own), look())[0].words).toContain(words);
  // No label is asked for where our line stays off.
  const ads = { ads: news({ state: "own", tag_id: "AW-123456789" }) };
  const [row] = verdicts(site({ google_ads: "AW-123456789" }, ads), look());
  expect(row).toMatchObject({ tone: "good", act: null });
  // Its own Tag Manager can hear of leads: its ID here is all it takes.
  const manager = { gtm: news({ state: "own", tag_id: "GTM-FICT123" }) };
  expect(verdicts(site({}, manager), look())[0].act).toEqual({
    kind: "edit",
    label: "Add GTM-FICT123",
    use: "GTM-FICT123",
  });
});

it("another ID written there didn't stop ours when ours ran", () => {
  const [row] = verdicts(
    site(GA, { ga4: news({ tag_id: "G-FICT123456" }) }),
    look({
      found: [{ kind: "ga4", tag_id: "G-OTHER12345", place: "manager" }],
    }),
  );
  expect(row).toMatchObject({ tone: "good", words: null });
});

it("shows the tags a page brought by itself", () => {
  const own = site(
    {},
    { meta: news({ state: "own", tag_id: "123456789012345" }) },
  );
  expect(verdicts(own, null)).toMatchObject([
    { kind: "meta", mine: false, id: "123456789012345", tone: "good" },
  ]);
  const two = verdicts(
    site({}),
    look({
      found: [
        { kind: "ga4", tag_id: "G-ONE1234567", place: "page" },
        { kind: "ga4", tag_id: "G-TWO1234567", place: "page" },
      ],
    }),
  );
  expect(two[0].words).toContain("G-ONE1234567, G-TWO1234567");
});

it("before a test, what a visit saw is said and nothing is guessed", () => {
  const seen = site({ ...GTM, ...GA }, { gtm: news() });
  expect(verdicts(seen, null).map((row) => row.onPage)).toEqual([true, null]);
});

it("no line, no tags: unless the site said hello today", () => {
  const gone = look({ state: "no_line" });
  const quiet = site(GTM, {}, OLD);
  expect(headline(quiet, verdicts(quiet, gone), gone).tone).toBe("fault");
  expect(verdicts(quiet, gone)[0].onPage).toBe(false);
  // A script of the site adds the line: the page's own text doesn't show it.
  const alive = site(GTM, { gtm: news() });
  expect(headline(alive, verdicts(alive, gone), gone).title).toBe(
    "It's running",
  );
  const shut = look({ state: "unreachable" });
  expect(verdicts(quiet, shut)[0].onPage).toBeNull();
});

it("counts what is left, and nothing", () => {
  const some = site({ ...GTM, ...GA }, { gtm: news() });
  expect(headline(some, verdicts(some, look()), look()).title).toBe(
    "1 of 2 seen running",
  );
  const none = site({});
  expect(headline(none, verdicts(none, look()), look()).title).toBe(
    "No tags on this site",
  );
});

it("the newest thing a visit said, and short times", () => {
  const seen = site(GTM, { gtm: news({ at: OLD }), meta: news() });
  expect(latestNews(seen)).toBe(Date.parse(NOW));
  expect(latestNews(site(GTM))).toBe(0);
  expect(shortAt("2026-12-25T05:12:00.000Z", new Date(NOW))).toBe("Yesterday");
  expect(shortAt(OLD, new Date(NOW))).toBe("20 Dec");
  expect(shortAt(null, new Date(NOW))).toBeNull();
});

it("takes the ID out of a pasted code, and nothing else", () => {
  expect(
    idInside("gtm", "…(window,document,'script','dataLayer','GTM-FICT123');"),
  ).toBe("GTM-FICT123");
  expect(idInside("meta", "fbq('init', '123456789012345');")).toBe(
    "123456789012345",
  );
  expect(
    idInside("ga4", '<script async src="…/gtag/js?id=G-FICT123456"></script>'),
  ).toBe("G-FICT123456");
  expect(
    idInside("ads", "gtag('config'); send_to: 'AW-123456789/FictLabel_01'"),
  ).toBe("AW-123456789/FictLabel_01");
  expect(
    idInside(
      "clarity",
      '(window, document, "clarity", "script", "ab12cd34ef");',
    ),
  ).toBe("ab12cd34ef");
  expect(idInside("linkedin", '_linkedin_partner_id = "1234567";')).toBe(
    "1234567",
  );
  expect(idInside("gtm", "GTM-FICT123")).toBeNull(); // the ID itself pastes as it is
  expect(idInside("meta", "call 9876500041")).toBeNull();
  expect(codeProblem("clarity", "ab12cd34ef")).toBeNull();
  expect(codeProblem("google_tag_manager", "G-AB12CD34EF")).toContain("GTM-");
  expect(codeProblem("linkedin_conversion", "x")).toContain("digits");
});

it("a site without a Pixel of its own shows the company's, and its own comes first", () => {
  const company = "123456789012345";
  const plain = site({}, { meta: news({ tag_id: company }) });
  expect(verdicts(plain, look(), company)).toMatchObject([
    { kind: "meta", id: company, company: true, mine: true, tone: "good" },
  ]);
  const own = site({ meta_pixel: "999888777666555" });
  const [row] = verdicts(own, look(), company);
  expect(row.id).toBe("999888777666555");
  expect(row).not.toHaveProperty("company");
});
