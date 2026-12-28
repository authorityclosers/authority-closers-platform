"use client";

/**
 * The rest of the Meta page, under the five answers: the Pixel of each website,
 * what Meta hears when a lead reaches a stage, and the last events with what
 * became of them. A tap on a line changes it; nothing here needs Meta's own
 * pages except its ID.
 */

import {
  ArrowRight,
  Check,
  ChevronRight,
  Clock,
  Globe,
  TriangleAlert,
} from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";

import { HeroCall } from "../dashboard/hero-call";
import {
  confirmMatches,
  readAds,
  retryEvent,
  type AdEvent,
  type AdsView,
  type MatchView,
} from "../leads/journey/journey-client";
import { ago } from "../leads/leads-client";
import { idInside } from "../leads/websites/tag-kinds";
import { verdicts } from "../leads/websites/tag-verdicts";
import {
  lookAtTags,
  readWebsites,
  saveWebsiteTags,
  type TagLook,
  type Website,
  type Websites,
} from "../leads/websites/websites-client";
import { notify } from "../notice-center";
import { useLeadLink } from "../leads/use-lead-link";
import { SlideText } from "../report-library/call-parts";
import { Address } from "../ui/address";
import { Skeleton } from "../ui/kit";
import { Sheet } from "../ui/sheet";
import { said } from "./campaigns-client";
import styles from "./meta-part.module.css";
import { canRetry, eventName, fateOf, heard } from "./meta-words";
import { pixelId } from "./tracking-sheets";

const wrong = (title: string, reason: unknown) =>
  notify({ id: "meta-part", tone: "error", title, message: said(reason) });
const right = (title: string) =>
  notify({ id: "meta-part", tone: "success", title, timeout: 4000 });

function useOnce<T>(read: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null);
  const [failed, setFailed] = useState(false);
  const [round, setRound] = useState(0);
  useEffect(() => {
    let here = true;
    read().then(
      (next) => {
        if (!here) return;
        setData(next);
        setFailed(false);
      },
      () => here && setFailed(true),
    );
    return () => {
      here = false;
    };
  }, [read, round]);
  return { data, failed, put: setData, again: () => setRound((n) => n + 1) };
}

function Part({
  title,
  loading,
  failed,
  onAgain,
  children,
}: {
  title: string;
  loading: boolean;
  failed: boolean;
  onAgain: () => void;
  children: React.ReactNode;
}) {
  return (
    <section className={styles.part} aria-label={title} aria-busy={loading}>
      <h2>{title}</h2>
      {failed ? (
        <p className={styles.quiet}>
          This part didn’t load.
          <button
            type="button"
            data-sx-feature="meta_part_again"
            onClick={onAgain}
          >
            Try again
          </button>
        </p>
      ) : loading ? (
        <ul className={styles.rows} aria-hidden="true">
          {[0, 1, 2].map((at) => (
            <li key={at}>
              <span className={styles.row}>
                <Skeleton width={36} height={36} radius="circle" />
                <span className={styles.words}>
                  <Skeleton width="62%" height={17} />
                  <Skeleton width="40%" height={14} />
                </span>
              </span>
            </li>
          ))}
        </ul>
      ) : (
        children
      )}
    </section>
  );
}

/** `round` changes when the page above changed something these read. */
export function MetaPart({ round }: { round: string }) {
  return <Parts key={round} />;
}

function Parts() {
  const sites = useOnce(readWebsites);
  const ads = useOnce(readAds);
  // From a website's tags ("Change Meta Pixel"): that website is open at once.
  const asked = useSearchParams();
  const [site, setSite] = useState<{
    id: string;
    open: boolean;
    use?: string;
  } | null>(() => {
    const id = asked.get("site");
    return id
      ? { id, open: true, use: pixelId(asked.get("id") ?? "") ?? undefined }
      : null;
  });
  const [stage, setStage] = useState<{ key: string; open: boolean } | null>(
    null,
  );
  const meta = ads.data?.providers.find((one) => one.id === "meta");
  const events = ads.data?.recent.filter((one) => one.provider === "meta");
  const going = Boolean(meta?.destination);
  const chosen = sites.data?.sites.find((one) => one.site_id === site?.id);
  const match = meta?.matches.find((one) => one.stageKey === stage?.key);
  const nothing = !going && !events?.length;
  return (
    <>
      {sites.data && !sites.data.sites.length ? null : (
        <Part
          title="Pixel on each website"
          loading={!sites.data}
          failed={sites.failed && !sites.data}
          onAgain={sites.again}
        >
          <ul className={styles.rows}>
            {sites.data?.sites.map((one) => {
              const own = one.tags?.meta_pixel;
              const id = own ?? sites.data?.company_pixel;
              return (
                <li key={one.site_id}>
                  <button
                    type="button"
                    className={styles.row}
                    aria-haspopup="dialog"
                    data-sx-feature="meta_site_pixel"
                    onClick={() => setSite({ id: one.site_id, open: true })}
                  >
                    <span className={styles.icon} aria-hidden="true">
                      <Globe size={19} />
                    </span>
                    <span className={styles.words}>
                      <strong>
                        <Address value={one.host} />
                      </strong>
                      <small>
                        {id
                          ? `${id}${own ? "" : ", the company’s"}`
                          : "No Pixel yet"}
                      </small>
                    </span>
                    <ChevronRight size={19} aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>
        </Part>
      )}
      {ads.data && nothing ? null : (
        <>
          <Part
            title="What Meta hears"
            loading={!ads.data}
            failed={ads.failed && !ads.data}
            onAgain={ads.again}
          >
            <ul className={styles.rows}>
              {meta?.matches.map((one) => (
                <li key={one.stageKey}>
                  <button
                    type="button"
                    className={styles.stage}
                    aria-haspopup="dialog"
                    aria-label={`${one.stageLabel}: Meta hears ${heard(one) ?? "nothing"}. Change it`}
                    data-sx-feature="meta_stage"
                    onClick={() => setStage({ key: one.stageKey, open: true })}
                  >
                    <strong>{one.stageLabel}</strong>
                    <ArrowRight size={16} aria-hidden="true" />
                    <span data-off={heard(one) ? undefined : ""}>
                      {heard(one) ?? "Nothing"}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </Part>
          {ads.failed && !ads.data ? null : (
            <Part
              title="Last sent"
              loading={!ads.data}
              failed={false}
              onAgain={ads.again}
            >
              {events?.length ? (
                <ul className={styles.rows}>
                  {events.map((one) => (
                    <Event key={one.id} event={one} onAds={ads.put} />
                  ))}
                </ul>
              ) : (
                <p className={styles.quiet}>
                  Nothing yet. It goes by itself when a lead moves.
                </p>
              )}
            </Part>
          )}
        </>
      )}
      {site && chosen && sites.data ? (
        <SiteSheet
          key={chosen.site_id}
          site={chosen}
          use={site.use}
          company={sites.data.company_pixel ?? null}
          open={site.open}
          onClose={() => {
            setSite({ ...site, open: false });
            // Read again, the page doesn't open it once more.
            if (asked.get("site"))
              window.history.replaceState(null, "", window.location.pathname);
          }}
          onSites={sites.put}
        />
      ) : null}
      {stage && match && ads.data ? (
        <StageSheet
          key={match.stageKey}
          match={match}
          version={ads.data.version}
          open={stage.open}
          onClose={() => setStage({ ...stage, open: false })}
          onAds={ads.put}
        />
      ) : null}
    </>
  );
}

function Event({
  event,
  onAds,
}: {
  event: AdEvent;
  onAds: (next: AdsView) => void;
}) {
  const leadLink = useLeadLink();
  const [busy, setBusy] = useState(false);
  const fate = fateOf(event);
  const Icon =
    fate.tone === "good" ? Check : fate.tone === "wait" ? Clock : TriangleAlert;
  return (
    <li>
      <div className={styles.row}>
        <span className={styles.icon} data-tone={fate.tone} aria-hidden="true">
          <Icon size={18} strokeWidth={2.3} />
        </span>
        <span className={styles.words}>
          <Link {...leadLink(event.leadId)} data-sx-feature="meta_event_lead">
            <SlideText>{event.leadName}</SlideText>
          </Link>
          <small>
            {event.eventName}, {ago(event.eventTime)}
            {event.test ? ", a test" : ""}
          </small>
          {fate.why ? <small>{fate.why}</small> : null}
        </span>
        <span className={styles.fate} data-tone={fate.tone}>
          {fate.title}
          {canRetry(event) ? (
            <button
              type="button"
              disabled={busy}
              data-sx-feature="meta_event_retry"
              onClick={() => {
                setBusy(true);
                retryEvent(event.id)
                  .then(onAds, (reason: unknown) =>
                    wrong("Not sent again", reason),
                  )
                  .finally(() => setBusy(false));
              }}
            >
              Send again
            </button>
          ) : null}
        </span>
      </div>
    </li>
  );
}

function SiteSheet({
  site,
  use,
  company,
  open,
  onClose,
  onSites,
}: {
  site: Website;
  /** An ID the website's test found: written already, saved by a tap. */
  use?: string;
  company: string | null;
  open: boolean;
  onClose: () => void;
  onSites: (next: Websites) => void;
}) {
  const own = site.tags?.meta_pixel ?? null;
  const [text, setText] = useState(use ?? own ?? "");
  const [busy, setBusy] = useState<"save" | "test" | null>(null);
  const [look, setLook] = useState<TagLook | null>(null);
  const id = pixelId(text);
  const kept = text.trim() === (own ?? "");
  const save = async (next: string | null) => {
    setBusy("save");
    try {
      onSites(await saveWebsiteTags(site.site_id, { meta_pixel: next }));
      right(next ? "It starts with the next visit" : "Taken off this website");
      setText(next ?? "");
      setLook(null);
    } catch (reason) {
      wrong("Not saved", reason);
    } finally {
      setBusy(null);
    }
  };
  const test = async () => {
    setBusy("test");
    try {
      setLook(await lookAtTags(site.site_id));
    } catch (reason) {
      wrong("The test didn’t run", reason);
    } finally {
      setBusy(null);
    }
  };
  const found = look
    ? verdicts(site, look, company).find((one) => one.kind === "meta")
    : null;
  const answer =
    look &&
    (look.state === "unreachable"
      ? { good: false, title: "Your page didn’t open for us" }
      : look.state !== "found"
        ? { good: false, title: "Our line isn’t on your page" }
        : found?.onPage && found.tone !== "fault"
          ? { good: true, title: "The Pixel is on your page" }
          : { good: false, title: "The Pixel isn’t running there" });
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={site.host}
      wide="center"
      data-sx-feature="meta_site_sheet"
    >
      <form
        className={styles.form}
        onSubmit={(event) => {
          event.preventDefault();
          if (id && !kept) void save(id);
        }}
      >
        <label className={styles.field}>
          <span>Pixel ID</span>
          <input
            inputMode="numeric"
            autoComplete="off"
            placeholder={company ?? "15 or 16 digits"}
            value={text}
            aria-invalid={text.length > 11 && !id}
            data-sx-feature="meta_site_pixel_type"
            onChange={(event) => {
              setText(event.target.value);
              setLook(null);
            }}
            onPaste={(event) => {
              const inside = idInside(
                "meta",
                event.clipboardData.getData("text"),
              );
              if (!inside) return;
              event.preventDefault();
              setText(inside);
            }}
          />
          <small>
            {!own && company
              ? "Empty: the company’s Pixel runs here."
              : "From Meta’s Events Manager. The whole code works too."}
          </small>
        </label>
        {answer ? (
          <div className={styles.answer} data-good={answer.good} role="status">
            {answer.good ? (
              <Check size={20} strokeWidth={2.4} aria-hidden="true" />
            ) : (
              <TriangleAlert size={20} aria-hidden="true" />
            )}
            <span>
              <strong>{answer.title}</strong>
              {found?.words ? <small>{found.words}</small> : null}
              {found?.loadedAt ? (
                <small>Last started {ago(found.loadedAt)}</small>
              ) : null}
            </span>
          </div>
        ) : null}
        {kept && (own || company) ? (
          <HeroCall
            phone={false}
            disabled={busy !== null || site.test}
            data-sx-feature="meta_site_test"
            onClick={() => void test()}
          >
            {busy === "test"
              ? "Reading your page"
              : look
                ? "Test again"
                : "Test it"}
          </HeroCall>
        ) : (
          <HeroCall
            type="submit"
            phone={false}
            disabled={!id || busy !== null}
            data-sx-feature="meta_site_save"
          >
            {busy === "save" ? "Saving" : "Save"}
          </HeroCall>
        )}
        {own ? (
          <button
            type="button"
            className={styles.off}
            disabled={busy !== null}
            data-sx-feature="meta_site_off"
            onClick={() => void save(null)}
          >
            {company ? "Use the company’s Pixel here" : "Take it off"}
          </button>
        ) : null}
      </form>
    </Sheet>
  );
}

function StageSheet({
  match,
  version,
  open,
  onClose,
  onAds,
}: {
  match: MatchView;
  version: number;
  open: boolean;
  onClose: () => void;
  onAds: (next: AdsView) => void;
}) {
  const now = heard(match);
  const [text, setText] = useState(now ?? match.suggested ?? "");
  const [busy, setBusy] = useState(false);
  const name = eventName(text);
  const save = async (next: string | null) => {
    setBusy(true);
    try {
      onAds(await confirmMatches("meta", version, { [match.stageKey]: next }));
      onClose();
    } catch (reason) {
      wrong("Not saved", reason);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={match.stageLabel}
      wide="center"
      data-sx-feature="meta_stage_sheet"
    >
      <form
        className={styles.form}
        onSubmit={(event) => {
          event.preventDefault();
          if (name) void save(name);
        }}
      >
        <label className={styles.field}>
          <span>Meta hears</span>
          <input
            autoComplete="off"
            maxLength={50}
            value={text}
            aria-invalid={Boolean(text.trim()) && !name}
            data-sx-feature="meta_stage_type"
            onChange={(event) => setText(event.target.value)}
          />
          <small>
            {text.trim() && !name
              ? "English letters, numbers and spaces only."
              : "The same name shows in Meta’s Events Manager."}
          </small>
        </label>
        <HeroCall
          type="submit"
          phone={false}
          disabled={!name || busy}
          data-sx-feature="meta_stage_save"
        >
          Save
        </HeroCall>
        {now ? (
          <button
            type="button"
            className={styles.off}
            disabled={busy}
            data-sx-feature="meta_stage_off"
            onClick={() => void save(null)}
          >
            Tell Meta nothing at this stage
          </button>
        ) : null}
      </form>
    </Sheet>
  );
}
