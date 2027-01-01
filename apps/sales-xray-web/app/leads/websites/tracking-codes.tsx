"use client";

/**
 * A site's tags, as easy as pasting an ID, and Test my tags: Google Tag Manager, Meta pixel,
 * Google Analytics, Google Ads, Microsoft Clarity and LinkedIn. IDs only, checked for their
 * shape here and on the server; the website line starts them on that site and tells them of
 * each lead once (public/sx.js). The test reads the page and shows what real visits said;
 * its words are in tag-verdicts.ts. The Meta Pixel is seen and tested here as well, and its
 * ID is put in at one place only: "Is tracking working?".
 */

import { Check, ExternalLink, Minus, Pencil, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useState } from "react";

import { pixelHref } from "../../campaigns/campaigns-href";
import { notify } from "../../notice-center";
import { BrandMark } from "../../report-entities";
import { Button } from "../../ui/kit";
import { LeadsError } from "../leads-client";
import { checkWords } from "./add-website";
import {
  codeProblem,
  idInside,
  tagInfo,
  TAGS,
  type Field,
  type TagInfo,
} from "./tag-kinds";
import {
  headline,
  latestNews,
  lineMissing,
  shortAt,
  verdicts,
  type Verdict,
} from "./tag-verdicts";
import {
  lookAtTags,
  saveWebsiteTags,
  type SiteTags,
  type TagKind,
  type TagLook,
  type Website,
  type Websites,
} from "./websites-client";
import styles from "./tags.module.css";

const EMPTY: SiteTags = {
  meta_pixel: null,
  google_analytics: null,
  google_ads: null,
  google_ads_label: null,
  google_tag_manager: null,
  clarity: null,
  linkedin: null,
  linkedin_conversion: null,
};
// While a visit of the owner's own is awaited: how often the card is read, and how long.
const EVERY_MS = 4000;
const UP_TO_MS = 3 * 60_000;

/** The IDs put in here; the Pixel's place is another (campaigns/meta-part.tsx). */
const codesOf = (tags: SiteTags | undefined) =>
  Object.entries(tags ?? {}).filter(
    ([field, id]) => id && field !== "meta_pixel",
  );
const hasCodes = (tags: SiteTags | undefined) => codesOf(tags).length > 0;

const said = (reason: unknown) =>
  reason instanceof LeadsError
    ? reason.message
    : "Sales XRay isn't answering. Try again.";

function Mark({ tag, size }: { tag: TagInfo; size: number }) {
  return <BrandMark brand={{ name: tag.name, ...tag.mark }} size={size} />;
}

function Fact({
  label,
  value,
  quiet = false,
}: {
  label: string;
  /** A plain word, not an answer. */
  quiet?: boolean;
  /** null: nobody can say yet. */
  value: string | boolean | null;
}) {
  return (
    <div
      data-known={value === null || quiet ? undefined : String(value !== false)}
    >
      <dt>{label}</dt>
      <dd>
        {value === true ? (
          <Check size={16} strokeWidth={3} aria-label="Yes" />
        ) : value === false ? (
          <X size={16} strokeWidth={3} aria-label="No" />
        ) : value === null ? (
          <Minus size={16} aria-label="Not seen yet" />
        ) : (
          value
        )}
      </dd>
    </div>
  );
}

/** The box for one tag: paste the ID or the whole code, save, or take it off. */
function Editor({
  tag,
  tags,
  use,
  busy,
  onSave,
}: {
  tag: TagInfo;
  tags: SiteTags;
  /** An ID the test found, offered instead of the one kept. */
  use?: string;
  busy: boolean;
  onSave: (change: Partial<SiteTags>) => void;
}) {
  const id = useId();
  const kept = tags[tag.field] ?? "";
  const keptMore = (tag.more && tags[tag.more.field]) ?? "";
  const [value, setValue] = useState(use ?? kept);
  const [more, setMore] = useState(keptMore);
  const [left, setLeft] = useState(false);
  const typed = value.trim();
  const whole = tag.kind === "ads" && typed.includes("/");
  const problem = codeProblem(tag.field, value);
  const moreProblem =
    tag.more && !whole ? codeProblem(tag.more.field, more) : null;
  const changed = typed !== kept || (!whole && more.trim() !== keptMore);
  const box = (
    field: Field,
    label: string,
    placeholder: string,
    now: string,
    set: (next: string) => void,
    wrong: string | null,
  ) => (
    <label className={styles.box}>
      <span>{label}</span>
      <input
        data-sx-feature="lead_websites_tag_id"
        value={now}
        placeholder={placeholder}
        aria-label={label}
        aria-invalid={left && wrong ? true : undefined}
        aria-describedby={left && wrong ? `${id}-${field}` : undefined}
        autoCapitalize="none"
        autoCorrect="off"
        autoComplete="off"
        spellCheck={false}
        inputMode={tag.digits ? "numeric" : "text"}
        maxLength={80}
        onChange={(event) => set(event.target.value)}
        onPaste={(event) => {
          if (field !== tag.field) return;
          const inside = idInside(
            tag.kind,
            event.clipboardData.getData("text"),
          );
          if (!inside) return;
          event.preventDefault();
          set(inside);
        }}
        onBlur={() => setLeft(true)}
      />
      {left && wrong ? (
        <small id={`${id}-${field}`} data-wrong="">
          {wrong}
        </small>
      ) : null}
    </label>
  );
  return (
    <div className={styles.editor}>
      {box(
        tag.field,
        `${tag.name} ID`,
        tag.placeholder,
        value,
        setValue,
        problem,
      )}
      {tag.more && typed && !whole
        ? box(
            tag.more.field,
            tag.more.name,
            tag.more.placeholder,
            more,
            setMore,
            moreProblem,
          )
        : null}
      <p>
        {tag.more && typed && !whole && !more.trim()
          ? tag.more.without
          : typed
            ? tag.where
            : "Paste the ID, or the whole code: we take the ID out of it."}
      </p>
      <div className={styles.acts}>
        <Button
          data-sx-feature="lead_websites_tag_save"
          variant="primary"
          disabled={busy || !typed || !changed || !!problem || !!moreProblem}
          onClick={() =>
            onSave({
              [tag.field]: typed,
              ...(tag.more
                ? { [tag.more.field]: whole ? null : more.trim() || null }
                : {}),
            })
          }
        >
          {busy ? "Saving…" : "Save"}
        </Button>
        {kept ? (
          <Button
            data-sx-feature="lead_websites_tag_remove"
            disabled={busy}
            onClick={() =>
              onSave({
                [tag.field]: null,
                ...(tag.more ? { [tag.more.field]: null } : {}),
              })
            }
          >
            Take it off
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export function TrackingCodes({
  site,
  sites,
  companyPixel = null,
  scriptUrl,
  snippet,
  now,
  onData,
  poll,
}: {
  site: Website;
  sites: Website[];
  /** Runs here while this site has no Pixel of its own. */
  companyPixel?: string | null;
  scriptUrl: string;
  /** The website line, for a page that lost it. */
  snippet: string | null;
  now: Date;
  onData: (next: Websites) => void;
  /** Reads the card again, while a visit is awaited. */
  poll?: () => Promise<unknown>;
}) {
  const tags = site.tags ?? EMPTY;
  const [editing, setEditing] = useState<{
    kind: TagKind;
    use?: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [looked, setLook] = useState<TagLook | null>(null);
  const paused = site.status === "paused";
  const look = paused ? null : looked;
  const [looking, setLooking] = useState(false);
  // When the owner opened the site to see its tags run: the card is read until it says so.
  const [opened, setOpened] = useState<{ at: number; news: number } | null>(
    null,
  );
  const [gaveUp, setGaveUp] = useState(false);
  const heard = opened !== null && latestNews(site) > opened.news;

  useEffect(() => {
    if (opened === null || !poll || heard) return;
    const timer = window.setInterval(() => {
      if (Date.now() - opened.at > UP_TO_MS) {
        window.clearInterval(timer);
        return setGaveUp(true);
      }
      if (document.visibilityState === "visible") void poll().catch(() => {});
    }, EVERY_MS);
    return () => window.clearInterval(timer);
  }, [opened, poll, heard]);

  const rows: Verdict[] = verdicts(site, look, companyPixel);
  const missing = TAGS.filter(
    (tag) => !rows.some((row) => row.kind === tag.kind),
  );
  const twin = hasCodes(site.tags)
    ? undefined
    : sites.find(
        (item) => item.site_id !== site.site_id && hasCodes(item.tags),
      );

  const save = async (change: Partial<SiteTags>, title: string) => {
    setBusy(true);
    try {
      onData(
        await saveWebsiteTags(
          site.site_id,
          // Only what changed: another person's tag of a moment ago stays. A server from
          // before the tests takes all of them at once.
          site.tag_news ? change : { ...tags, ...change },
        ),
      );
      setEditing(null);
      setLook(null);
      notify({ id: "website-tags", tone: "success", title, timeout: 5000 });
    } catch (reason) {
      notify({
        id: "website-tags",
        tone: "error",
        title: "The tag wasn't saved",
        message: said(reason),
      });
    } finally {
      setBusy(false);
    }
  };

  const test = async () => {
    setLooking(true);
    setEditing(null);
    try {
      const [found] = await Promise.all([
        lookAtTags(site.site_id),
        poll?.().catch(() => {}),
      ]);
      setLook(found);
    } catch (reason) {
      notify({
        id: "website-tags-look",
        tone: "error",
        title: "The test didn't run",
        message: said(reason),
      });
    } finally {
      setLooking(false);
    }
  };

  const answer = look ? headline(site, rows, look) : null;
  const gone = !!look && lineMissing(site, look);
  const copy = async () => {
    const done = await navigator.clipboard
      ?.writeText(snippet ?? "")
      .then(() => true)
      .catch(() => false);
    notify({
      id: "website-tags-line",
      tone: done ? "success" : "error",
      title: done ? "Copied" : "Your browser didn't let us copy",
      message: done
        ? "Paste it into your site's head and publish."
        : "Tap Add website: the line is there to copy by hand.",
      timeout: 5000,
    });
  };
  const page = look?.page ?? `https://${site.host}/`;
  const path = new URL(page).pathname;
  const line =
    look && (gone || look.state === "unreachable")
      ? checkWords(look, scriptUrl)
      : null;
  const open = (primary: boolean) => (
    <a
      data-sx-feature="lead_websites_tags_open_site"
      className={styles.open}
      data-primary={primary ? "" : undefined}
      href={`${page}?sx_check=1`}
      target="_blank"
      rel="noopener noreferrer"
      onClick={() => {
        setGaveUp(false);
        setOpened({ at: Date.now(), news: latestNews(site) });
      }}
    >
      <ExternalLink size={16} aria-hidden="true" />
      Open my site
    </a>
  );
  const editor = (kind: TagKind) => (
    <Editor
      key={`${kind}-${editing?.use ?? ""}`}
      tag={tagInfo(kind)}
      tags={tags}
      use={editing?.use}
      busy={busy}
      onSave={(change) =>
        void save(
          change,
          change[tagInfo(kind).field]
            ? "Saved. It starts with the next visit."
            : "Taken off. It stops with the next visit.",
        )
      }
    />
  );
  const waiting = opened !== null && !heard;
  const adding = missing.find((tag) => tag.kind === editing?.kind);

  return (
    <section className={styles.tags} aria-label="Tags" aria-busy={looking}>
      <div className={styles.answer} role="status" aria-live="polite">
        {answer ? (
          <h4 data-tone={answer.tone}>{answer.title}</h4>
        ) : (
          <h4>Tags</h4>
        )}
      </div>
      {line ? (
        <div className={styles.line}>
          <strong>{line.title}</strong>
          <p>{line.next}</p>
          {gone && snippet ? (
            <Button
              data-sx-feature="lead_websites_tags_copy_line"
              className={styles.repair}
              onClick={() => void copy()}
            >
              Copy the line
            </Button>
          ) : null}
        </div>
      ) : null}
      {rows.length ? (
        <ul className={styles.rows}>
          {rows.map((row) => {
            const tag = tagInfo(row.kind);
            const isOpen = editing?.kind === row.kind;
            const shows =
              !paused &&
              !(gone && row.mine) &&
              (!!look || !!site.tag_news?.[row.kind]);
            const act = row.act;
            return (
              <li
                key={row.kind}
                data-tone={shows && look ? row.tone : undefined}
              >
                <span className={styles.mark} aria-hidden="true">
                  <Mark tag={tag} size={22} />
                </span>
                <div className={styles.name}>
                  <strong>{tag.name}</strong>
                  <small>
                    {row.id ?? "On your page"}
                    {row.company
                      ? " · your company's"
                      : row.mine || !row.id
                        ? ""
                        : " · on your page"}
                  </small>
                </div>
                {row.mine && row.kind === "meta" ? (
                  <Link
                    className={styles.pencil}
                    href={pixelHref(site.site_id)}
                    data-sx-feature="lead_websites_pixel"
                    aria-label={`Change ${tag.name}`}
                  >
                    <Pencil size={16} aria-hidden="true" />
                  </Link>
                ) : row.mine ? (
                  <button
                    type="button"
                    className={styles.pencil}
                    data-sx-feature="lead_websites_tag_edit"
                    aria-label={`Change ${tag.name}`}
                    aria-expanded={isOpen}
                    onClick={() =>
                      setEditing(isOpen ? null : { kind: row.kind })
                    }
                  >
                    {isOpen ? (
                      <X size={17} aria-hidden="true" />
                    ) : (
                      <Pencil size={16} aria-hidden="true" />
                    )}
                  </button>
                ) : null}
                {isOpen ? (
                  editor(row.kind)
                ) : shows ? (
                  <>
                    <dl className={styles.facts}>
                      <Fact label="On page" value={row.onPage} />
                      <Fact
                        label="Loaded"
                        value={shortAt(row.loadedAt, now)}
                        quiet={row.tone === "quiet"}
                      />
                      <Fact
                        label="Last lead"
                        value={
                          row.kind === "clarity"
                            ? "Not used"
                            : shortAt(row.leadAt, now)
                        }
                        quiet={row.kind === "clarity"}
                      />
                    </dl>
                    {row.words && look ? (
                      <p className={styles.words}>{row.words}</p>
                    ) : null}
                    {act?.kind === "edit" && look && row.kind === "meta" ? (
                      <Link
                        className={styles.repair}
                        href={pixelHref(site.site_id, act.use)}
                        data-sx-feature="lead_websites_pixel"
                      >
                        {act.label}
                      </Link>
                    ) : act?.kind === "edit" && look ? (
                      <Button
                        data-sx-feature="lead_websites_tag_repair"
                        className={styles.repair}
                        disabled={busy}
                        onClick={() =>
                          act.use
                            ? void save(
                                {
                                  [tag.field]: act.use,
                                  // The label of the ID before it counts nothing here.
                                  ...(tag.more && { [tag.more.field]: null }),
                                },
                                "Saved. It counts from the next visit.",
                              )
                            : setEditing({ kind: row.kind })
                        }
                      >
                        {act.label}
                      </Button>
                    ) : null}
                  </>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {missing.length ? (
        <div
          className={styles.add}
          role="group"
          aria-label="Add a tag"
          data-count={missing.length}
        >
          {missing.map((tag) =>
            tag.kind === "meta" ? (
              <Link
                key={tag.kind}
                href={pixelHref(site.site_id)}
                data-sx-feature="lead_websites_pixel"
                aria-label={`Add ${tag.name}`}
              >
                <Mark tag={tag} size={22} />
                {tag.short}
              </Link>
            ) : (
              <button
                key={tag.kind}
                type="button"
                data-sx-feature="lead_websites_tag_add"
                aria-expanded={editing?.kind === tag.kind}
                aria-label={`Add ${tag.name}`}
                onClick={() =>
                  setEditing(
                    editing?.kind === tag.kind ? null : { kind: tag.kind },
                  )
                }
              >
                <Mark tag={tag} size={22} />
                {tag.short}
              </button>
            ),
          )}
        </div>
      ) : null}
      {adding ? <div className={styles.new}>{editor(adding.kind)}</div> : null}
      {twin && !editing ? (
        <Button
          data-sx-feature="lead_websites_codes_same"
          className={styles.same}
          disabled={busy}
          onClick={() =>
            void save(
              Object.fromEntries(codesOf(twin.tags)),
              "Saved. They start with the next visit.",
            )
          }
        >
          Same as {twin.host}
        </Button>
      ) : null}
      {editing || paused ? null : (
        <div className={styles.go}>
          {look && !site.test && !gone ? open(answer?.tone !== "good") : null}
          <Button
            data-sx-feature="lead_websites_tags_test"
            variant={look ? undefined : "primary"}
            disabled={looking || site.test}
            onClick={() => void test()}
          >
            {looking
              ? "Reading your page…"
              : look
                ? "Test again"
                : "Test my tags"}
          </Button>
        </div>
      )}
      {paused ? (
        <p className={styles.fine}>
          This site is paused, so its tags don&apos;t start. Resume it below to
          test them.
        </p>
      ) : site.test ? (
        <p className={styles.fine}>
          This is a test address, so its tags can&apos;t be tested from here.
        </p>
      ) : waiting ? (
        <p className={styles.fine} role="status">
          {gaveUp
            ? "No visit reached us. Open the site again in a normal browser, without an ad blocker."
            : "Waiting for your visit. This updates by itself."}
        </p>
      ) : look && !line ? (
        <p className={styles.fine}>
          We read{" "}
          {path === "/" || path.length > 40 || path.includes("%")
            ? "your page"
            : `your page ${path}`}{" "}
          just now. Loaded and Last lead come from real visits. What Google or
          Meta counted shows only in their own apps.
          {rows.some((row) => row.kind === "gtm" && row.mine)
            ? " In Tag Manager, leads count through a trigger for sales_xray_lead."
            : null}
        </p>
      ) : null}
    </section>
  );
}
