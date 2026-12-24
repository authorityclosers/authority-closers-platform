"use client";

/**
 * Websites and landing pages (owner, 30 Oct 2026: "connecting websites matters a lot to
 * customers… today's way of adding websites and landing pages is a frustrating
 * experience"). For owners and admins, on Leads → Sources: one card that says how many
 * sites are live, and one action, Add website (add-website.tsx). Each site opens its own
 * sheet with its pages (visits, lead forms, leads and how many visits filled a form), its
 * tracking codes, and Send test lead, Pause and Remove.
 */

import {
  ExternalLink,
  Globe,
  Pause,
  Play,
  RefreshCw,
  Send,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { notify } from "../../notice-center";
import { Button } from "../../ui/kit";
import { Sheet } from "../../ui/sheet";
import { AppCard, AppCardSkeleton, AppLogo, StatusPill } from "../app-card";
import { LeadsError } from "../leads-client";
import { AddSheet, plural, trouble } from "./add-website";
import { TrackingCodes } from "./tracking-codes";
import {
  percent,
  PLATFORM_NAMES,
  readWebsites,
  removeWebsite,
  sendWebsiteTestLead,
  setWebsiteStatus,
  siteLine,
  startWebsites,
  type Website,
  type Websites,
} from "./websites-client";
import styles from "./websites.module.css";

const TITLE = "Websites and landing pages";

function SiteSheet({
  site,
  sites,
  now,
  onData,
  onClose,
}: {
  site: Website | null;
  sites: Website[];
  now: Date;
  onData: (next: Websites) => void;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  // Which site's Remove is being confirmed: another site opens without it.
  const [removingId, setRemovingId] = useState<string | null>(null);
  // The site stays drawn while its sheet slides away.
  const [shown, setShown] = useState<Website | null>(site);
  if (site && site !== shown) setShown(site);
  const current = site ?? shown;
  if (!current) return null;
  const removing = removingId === current.site_id;
  const setRemoving = (on: boolean) =>
    setRemovingId(on ? current.site_id : null);

  const act = async (work: () => Promise<void>, title: string) => {
    setBusy(true);
    try {
      await work();
    } catch (reason) {
      trouble("website-site", title, reason);
    } finally {
      setBusy(false);
    }
  };

  const paused = current.status === "paused";
  return (
    <Sheet
      open={!!site}
      onClose={onClose}
      title={current.host}
      description={siteLine(current, now)}
      lead={<AppLogo icon={Globe} size={36} />}
      className={styles.sheet}
    >
      <div className={styles.flow}>
        <div className={styles.stats} aria-label="Last 30 days">
          <div className={styles.stat}>
            <strong>{current.views.toLocaleString("en-IN")}</strong>
            <span>Visits</span>
          </div>
          <div className={styles.stat}>
            <strong>{current.leads.toLocaleString("en-IN")}</strong>
            <span>New leads</span>
          </div>
          <div className={styles.stat}>
            <strong>{percent(current.rate)}</strong>
            <span>Filled a form</span>
          </div>
        </div>
        <p className={styles.hint}>
          Last 30 days
          {current.platform && PLATFORM_NAMES[current.platform]
            ? ` · built with ${PLATFORM_NAMES[current.platform]}`
            : ""}
          {current.blocked
            ? ` · ${plural(current.blocked, "bot fill", "bot fills")} turned away`
            : ""}
          {current.test ? " · a test address: its leads are test data" : ""}
        </p>

        <TrackingCodes
          key={current.site_id}
          site={current}
          sites={sites}
          onData={onData}
        />

        <section aria-label="Pages">
          <h4 className={styles.listHead}>Pages</h4>
          {current.pages.length ? (
            <ul className={styles.pages}>
              {current.pages.map((page) => (
                <li key={page.path} className={styles.page}>
                  <span className={styles.pageText}>
                    <strong>{page.title || page.path}</strong>
                    <small>
                      {page.title ? `${page.path} · ` : ""}
                      {plural(page.views, "visit", "visits")} ·{" "}
                      {page.forms
                        ? plural(page.forms, "form", "forms")
                        : "no form"}
                    </small>
                  </span>
                  <span className={styles.pageNumbers}>
                    <strong>{plural(page.leads, "lead", "leads")}</strong>
                    <small>{percent(page.rate)}</small>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className={styles.empty}>
              No visits counted yet. Open a page of this site with the line on
              it.
            </p>
          )}
        </section>

        <div className={styles.chips}>
          <Button
            data-sx-feature="lead_websites_site_test_lead"
            className={styles.chip}
            disabled={busy || paused}
            onClick={() =>
              void act(async () => {
                await sendWebsiteTestLead(current.site_id);
                notify({
                  id: "website-test",
                  tone: "success",
                  title: "Test lead sent. It's under Leads → Test leads.",
                  timeout: 5000,
                });
              }, "The test lead wasn't sent")
            }
          >
            <Send size={15} aria-hidden="true" />
            Send test lead
          </Button>
          <a
            data-sx-feature="lead_websites_site_open"
            className={styles.chip}
            href={`https://${current.host}/?sx_check=1`}
            target="_blank"
            rel="noopener noreferrer"
          >
            <ExternalLink size={15} aria-hidden="true" />
            Open site
          </a>
          <Button
            data-sx-feature="lead_websites_site_pause"
            className={styles.chip}
            disabled={busy}
            onClick={() =>
              void act(
                async () =>
                  onData(
                    await setWebsiteStatus(
                      current.site_id,
                      paused ? "active" : "paused",
                    ),
                  ),
                paused ? "The site wasn't resumed" : "The site wasn't paused",
              )
            }
          >
            {paused ? (
              <Play size={15} aria-hidden="true" />
            ) : (
              <Pause size={15} aria-hidden="true" />
            )}
            {paused ? "Resume" : "Pause"}
          </Button>
        </div>

        {removing ? (
          <div className={styles.confirm} role="group" aria-label="Remove site">
            <p>
              Remove {current.host}? Its forms stop adding leads. Leads already
              here stay.
            </p>
            <div className={styles.chips}>
              <Button
                data-sx-feature="lead_websites_site_keep"
                className={styles.chip}
                onClick={() => setRemoving(false)}
              >
                Keep it
              </Button>
              <Button
                data-sx-feature="lead_websites_site_remove"
                className={styles.chip}
                data-danger=""
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    onData(await removeWebsite(current.site_id));
                    onClose();
                  }, "The site wasn't removed")
                }
              >
                <Trash2 size={15} aria-hidden="true" />
                Remove
              </Button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            data-sx-feature="lead_websites_site_remove_ask"
            className={styles.quietDanger}
            onClick={() => setRemoving(true)}
          >
            <Trash2 size={14} aria-hidden="true" />
            Remove this site
          </button>
        )}
      </div>
    </Sheet>
  );
}

function SiteRow({
  site,
  now,
  onOpen,
}: {
  site: Website;
  now: Date;
  onOpen: () => void;
}) {
  const tone =
    site.status === "paused" ? "off" : site.last_seen_at ? "live" : "waiting";
  return (
    <li>
      <button
        type="button"
        data-sx-feature="lead_websites_site_row"
        className={styles.site}
        onClick={onOpen}
      >
        <span className={styles.siteIcon} data-tone={tone} aria-hidden="true">
          <Globe size={18} />
        </span>
        <span className={styles.siteText}>
          <strong>{site.host}</strong>
          <small>{siteLine(site, now)}</small>
        </span>
        <span className={styles.siteNumbers}>
          <strong>{plural(site.leads, "lead", "leads")}</strong>
          <small>{percent(site.rate)} filled</small>
        </span>
      </button>
    </li>
  );
}

export function WebsitesCard({
  openAdd = null,
  openSite = null,
}: {
  /** Review fixtures only: Add website open, counting sites seen since then. */
  openAdd?: number | null;
  /** Review fixtures only: this site's sheet open. */
  openSite?: string | null;
} = {}) {
  const [data, setData] = useState<Websites | null>(null);
  // "error": the read failed (try again); "hidden": not an owner or admin here.
  const [failed, setFailed] = useState<false | "error" | "hidden">(false);
  const [addingSince, setAddingSince] = useState<number | null>(openAdd);
  const [openId, setOpenId] = useState<string | null>(openSite);
  const [busy, setBusy] = useState(false);
  // Counts changes made here: a read that began before one would bring back what it
  // replaced (a line just renewed), so it is dropped.
  const changes = useRef(0);
  const change = useCallback((next: Websites) => {
    changes.current += 1;
    setData(next);
  }, []);
  const poll = useCallback(() => {
    const at = changes.current;
    return readWebsites().then((next) => {
      if (changes.current === at) setData(next);
    });
  }, []);

  const load = useCallback(
    () =>
      readWebsites()
        .then((next) => {
          setData(next);
          setFailed(false);
        })
        .catch((reason) => {
          if (reason instanceof LeadsError && reason.status === 403) {
            setFailed("hidden");
            return;
          }
          setFailed("error");
          trouble("websites-read", "Websites didn't load", reason);
        }),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);

  const add = async () => {
    if (!data) return;
    const since = Date.now() - 60_000;
    if (data.key) {
      setAddingSince(since);
      return;
    }
    setBusy(true);
    try {
      change(await startWebsites());
      setAddingSince(since);
    } catch (reason) {
      trouble("websites-start", "Your website line wasn't made", reason);
    } finally {
      setBusy(false);
    }
  };

  const logo = <AppLogo icon={Globe} />;
  if (!data) {
    if (failed === "hidden") return null;
    if (!failed) return <AppCardSkeleton title={TITLE} logo={logo} />;
    return (
      <AppCard
        logo={logo}
        title={TITLE}
        summary="Websites didn't load."
        action={
          <Button
            data-sx-feature="lead_websites_retry"
            onClick={() => void load()}
          >
            <RefreshCw size={15} aria-hidden="true" />
            Try again
          </Button>
        }
      />
    );
  }

  const now = new Date(data.now);
  const live = data.sites.filter(
    (site) => site.status === "active" && site.last_seen_at,
  ).length;
  const status = live ? (
    <StatusPill tone="good">{live} live</StatusPill>
  ) : data.sites.length ? (
    <StatusPill tone="warn">Waiting</StatusPill>
  ) : (
    <StatusPill>Not connected</StatusPill>
  );
  const open = data.sites.find((site) => site.site_id === openId) ?? null;

  return (
    <div data-brand="website">
      <AppCard
        logo={logo}
        title={TITLE}
        status={status}
        summary="Every form on your site becomes a lead, with the page and the ad it came from."
        action={
          <Button
            data-sx-feature="lead_websites_add"
            variant="primary"
            disabled={busy}
            onClick={() => void add()}
          >
            Add website
          </Button>
        }
      >
        {data.sites.length ? (
          <>
            <ul className={styles.sites} aria-label="Your websites">
              {data.sites.map((site) => (
                <SiteRow
                  key={site.site_id}
                  site={site}
                  now={now}
                  onOpen={() => setOpenId(site.site_id)}
                />
              ))}
            </ul>
            <p className={styles.hint}>
              Last {data.period_days} days:{" "}
              {plural(data.views, "visit", "visits")} ·{" "}
              {plural(data.leads, "new lead", "new leads")} ·{" "}
              {percent(data.rate)} filled a form
            </p>
          </>
        ) : null}
      </AppCard>
      <AddSheet
        since={addingSince}
        data={data}
        onData={change}
        poll={poll}
        onClose={() => setAddingSince(null)}
        onOpenSite={(siteId) => {
          setAddingSince(null);
          setOpenId(siteId);
        }}
      />
      <SiteSheet
        site={open}
        sites={data.sites}
        now={now}
        onData={change}
        onClose={() => setOpenId(null)}
      />
    </div>
  );
}
