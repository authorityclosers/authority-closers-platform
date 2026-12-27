"use client";
import {
  FileSpreadsheet,
  Link2,
  Megaphone,
  RefreshCw,
  Webhook,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { everyWhileSeen } from "../../ui/while-seen";
import { notify } from "../../notice-center";
import { AppLogo } from "../../leads/app-card";
import { useAppConnect } from "../../leads/app-connect";
import { readGoogleFiles } from "../../leads/google-files-client";
import {
  AppSourceCard,
  SheetCard,
  useOtherSources,
} from "../../leads/other-sources";
import {
  GoogleTile,
  readGoogleAds,
  type GoogleStatus,
  type MetaForm,
  type MetaPage,
} from "../../leads/sources-view";
import { WebsitesCard } from "../../leads/websites/websites-card";
import {
  readWebsites,
  type Website,
} from "../../leads/websites/websites-client";
import {
  Door,
  Family,
  Fault,
  Go,
  Part,
  Say,
  Soft,
  steps as kit,
} from "../../settings/family";
import { Sheet } from "../../ui/sheet";
import { CampaignStatuses } from "./campaigns";
import {
  appStands,
  facebookStands,
  googleStands,
  headline,
  sheetStands,
  sitesStand,
  type PlaceId,
  type Standing,
} from "./lead-places-model";
import { MetaAccounts, problemFix, testOnly, topLine } from "./meta-accounts";
import { metaRequest, refreshForms, type MetaCatalogue } from "./meta-client";
import styles from "./sources.module.css";

const outcomes: Record<string, string> = {
  connected: "Facebook connected. Turn on the Pages that bring leads.",
  nopages:
    "No Pages shared. Sign in with the account that manages the Page and allow access.",
  cancelled: "Facebook sign-in cancelled. Your connections are unchanged.",
  failed: "Facebook sign-in did not finish. Connect again.",
};

const PLACES: { id: PlaceId; name: string; brands?: string[] }[] = [
  {
    id: "facebook",
    name: "Facebook & Instagram",
    brands: ["facebook", "instagram"],
  },
  { id: "google", name: "Google Ads", brands: ["googleads"] },
  { id: "sheet", name: "Google Sheet", brands: ["googlesheets"] },
  { id: "app", name: "Your own app or CRM" },
];

/** The place an address opens: ?from=, or the way back from a sign-in. */
function openedBy(params: URLSearchParams): Opened | null {
  const from = params.get("from");
  if (from === "campaigns") return from;
  if (PLACES.some((place) => place.id === from)) return from as PlaceId;
  if (params.get("meta") === "connected") return "facebook";
  return params.get("google") ? "google" : null;
}
type Opened = PlaceId | "campaigns";

/**
 * Lead sources (26 Dec 2026): every place leads come in from on one line, with
 * how it stands; a tap opens one. Your websites stand on the page itself.
 * Facebook is by the account that shared each Page (owner, 2 Nov 2026: which
 * account connected which Pages, which bring leads, and remove a wrong one).
 */
export function OrganisationSources() {
  const params = useSearchParams();
  const router = useRouter();
  const [opened, setOpened] = useState<Opened | null>(() =>
    openedBy(new URLSearchParams(params.toString())),
  );
  // Import from Google Sheet (Drive's picker) only where Google is set up, as
  // Connected apps says (phone personas ph1-23, 1 Nov 2026); a Sheet's link
  // (Google Sheet) works either way.
  const [googlePicker, setGooglePicker] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    readGoogleFiles(controller.signal).then(
      (files) => setGooglePicker(files.configured && files.picker),
      () => setGooglePicker(false),
    );
    return () => controller.abort();
  }, []);
  const others = useOtherSources(() => undefined);
  const [ads, setAds] = useState<GoogleStatus | null | undefined>();
  const [sites, setSites] = useState<Website[] | null>(null);
  const [attempt, setAttempt] = useState(0);
  // Read again when a place is closed: what changed in it shows on its line.
  useEffect(() => {
    if (opened) return;
    let live = true;
    readGoogleAds().then(
      (next) => live && setAds(next),
      () => live && setAds(null),
    );
    readWebsites().then(
      (next) => live && setSites(next.sites),
      // Not theirs to see, or lost: the websites' own card says which.
      () => live && setSites([]),
    );
    return () => {
      live = false;
    };
  }, [opened, attempt]);
  const [catalogue, setCatalogue] = useState<MetaCatalogue | null>(null);
  const [failed, setFailed] = useState(false);
  const request = useRef<AbortController | null>(null);
  const had = useRef(false);
  const load = useCallback(async () => {
    request.current?.abort();
    const control = new AbortController();
    request.current = control;
    try {
      const next = await metaRequest<MetaCatalogue>(
        "/status",
        undefined,
        AbortSignal.any([control.signal, AbortSignal.timeout(12000)]),
      );
      if (control.signal.aborted) return;
      if (!Array.isArray(next.pages)) throw new Error("No catalogue");
      had.current = true;
      setCatalogue(next);
      setFailed(false);
      // A Page that brings leads shows its forms as Meta has them now: the
      // list kept with it can be days old for a Page that takes some forms.
      await refreshForms(
        next.pages.filter((page) => page.active && !page.removed),
        (id, listed) => {
          if (!listed) return;
          setCatalogue((current) =>
            current
              ? {
                  ...current,
                  pages: current.pages.map((page) =>
                    page.pageId === id
                      ? { ...page, formsOnPage: listed as MetaForm[] }
                      : page,
                  ),
                }
              : current,
          );
        },
        control.signal,
      );
    } catch {
      if (control.signal.aborted) return;
      setFailed(true);
      // Never read: the page itself says so, with its button.
      if (!had.current) return;
      notify({
        id: "meta-catalogue",
        tone: "error",
        title: "Facebook Pages didn't load",
        message: "Your saved connections are kept.",
        action: {
          label: "Try again",
          run: () => setAttempt((value) => value + 1),
        },
      });
    }
  }, []);
  useEffect(() => {
    const timer = setTimeout(() => void load(), 0);
    return () => {
      clearTimeout(timer);
      request.current?.abort();
    };
  }, [load, attempt]);
  useEffect(() => {
    const result = params.get("meta");
    if (result && outcomes[result])
      notify({
        id: "meta-return",
        tone: result === "connected" ? "success" : "info",
        title: outcomes[result],
      });
  }, [params]);
  const complete = ({
    result,
    message,
  }: {
    result: string;
    message?: string;
  }) => {
    notify({
      id: "meta-connect",
      tone: result === "connected" ? "success" : "info",
      title: message ?? outcomes[result] ?? outcomes.failed,
    });
    if (result === "connected") void load();
  };
  // The exact start preserves re-authentication in the Android system-browser handoff too.
  const add = useAppConnect(
    "meta",
    complete,
    "/v1/lead-desk/meta/connect-sources",
  );
  const another = useAppConnect(
    "meta",
    complete,
    "/v1/lead-desk/meta/connect-another",
  );
  const pages: MetaPage[] = catalogue?.pages ?? [];
  const running = pages.some((page) => page.backfill?.state === "running");
  useEffect(() => {
    if (!running) return;
    return everyWhileSeen(() => void load(), 20000);
  }, [running, load]);

  const configured = catalogue?.configured === true;
  const summary = failed
    ? "Your Pages didn't load. What you connected is kept."
    : !catalogue
      ? "Reading your Pages…"
      : !configured
        ? "Facebook connections are not set up in this environment."
        : !pages.length
          ? "Connect the Facebook account that runs your Pages. Leads from their forms arrive here in seconds."
          : topLine(pages);

  const waiting: Standing = { on: false, said: "" };
  const lists = others.failed ? null : others;
  const stands: Record<PlaceId, Standing> = {
    facebook: catalogue || failed ? facebookStands(catalogue) : waiting,
    google:
      ads === undefined || others.loading
        ? waiting
        : googleStands(ads, lists?.google ?? []),
    sheet: others.loading ? waiting : sheetStands(lists?.sheets ?? null),
    app: others.loading ? waiting : appStands(lists?.apps ?? null),
  };
  const ready = PLACES.every((place) => stands[place.id].said) && sites;
  const lost = PLACES.some((place) => stands[place.id].lost);
  const top = headline([
    ...PLACES.map((place) => ({ name: place.name, ...stands[place.id] })),
    { name: "your website", ...sitesStand(sites ?? []) },
  ]);
  const stuck = pages.find(
    (page) => page.active && !page.removed && page.problem,
  );
  const fix = stuck ? problemFix(stuck) : null;
  const place = PLACES.find((item) => item.id === opened);
  // The sheet keeps what it shows while it slides away.
  const [shown, setShown] = useState<Opened | null>(opened);
  if (opened && opened !== shown) setShown(opened);
  const inside = opened ?? shown;
  const insidePlace = PLACES.find((item) => item.id === inside);

  return (
    <Family>
      {lost ? (
        // One that was not read may bring leads: no count, no "connect one".
        <Fault
          act={
            <Soft
              feature="org_setup_sources_read_again"
              onClick={() => {
                setAttempt((value) => value + 1);
                void others.load();
              }}
            >
              Try again
            </Soft>
          }
        >
          Some places didn&apos;t load. What you connected is kept.
        </Fault>
      ) : ready ? (
        <Say sub={top.sub}>{top.said}</Say>
      ) : (
        <div
          className={styles.ghost}
          role="status"
          aria-busy="true"
          aria-label="Reading where your leads come from"
        >
          <i />
          <i />
        </div>
      )}
      {stuck ? (
        <Fault
          act={
            fix?.signIn ? (
              <a
                data-sx-feature="org_setup_sources_fix"
                className={kit.go}
                href={fix.href}
                onClick={add}
              >
                Sign in to Facebook again
              </a>
            ) : (
              <Soft
                feature="org_setup_sources_fix_open"
                onClick={() => setOpened("facebook")}
              >
                See what to do
              </Soft>
            )
          }
        >
          {`New leads from ${stuck.name} have stopped.`}
        </Fault>
      ) : null}
      <Part>
        {PLACES.map(({ id, name, brands }) => (
          <Door
            key={id}
            feature="org_setup_sources_open"
            mark={
              <AppLogo
                {...(brands ? { brands } : { icon: Webhook })}
                size={40}
              />
            }
            name={name}
            said={
              stands[id].said || <i className={styles.ghostLine} aria-hidden />
            }
            tone={stands[id].tone}
            onClick={() => setOpened(id)}
          />
        ))}
      </Part>
      <WebsitesCard plate />
      <Part title="Bring in a list once">
        <Door
          feature="lead_sources_upload_file"
          mark={<AppLogo icon={FileSpreadsheet} size={40} />}
          name="Upload a file"
          said="Excel or CSV"
          onClick={() => router.push("/leads?import=file")}
        />
        {googlePicker ? (
          <Door
            feature="lead_sources_import_google"
            mark={<AppLogo brands={["googlesheets"]} size={40} />}
            name="Import from Google Sheet"
            said="Pick it from your Drive"
            onClick={() => router.push("/leads?import=google")}
          />
        ) : null}
      </Part>
      <Part title="Your ads">
        <Door
          feature="org_setup_campaigns"
          mark={<AppLogo icon={Megaphone} size={40} />}
          name="Campaign labels"
          said="Live, paused or ended, for your numbers here"
          onClick={() => setOpened("campaigns")}
        />
      </Part>
      <Sheet
        data-sx-feature="org_setup_sources_sheet"
        open={!!opened}
        onClose={() => setOpened(null)}
        title={place?.name ?? insidePlace?.name ?? "Campaign labels"}
        lead={
          insidePlace ? (
            <AppLogo
              {...(insidePlace.brands
                ? { brands: insidePlace.brands }
                : { icon: Webhook })}
              size={36}
            />
          ) : undefined
        }
      >
        <Family className={styles.sheet}>
          {inside === "facebook" ? (
            <>
              <div className={styles.top}>
                <p>{summary}</p>
                <button
                  type="button"
                  data-sx-feature="org_setup_sources_refresh_facebook_pages"
                  aria-label="Refresh Facebook Pages"
                  title="Refresh"
                  disabled={!catalogue && !failed}
                  onClick={() => void load()}
                >
                  <RefreshCw size={18} aria-hidden="true" />
                </button>
              </div>
              {configured && testOnly(pages) ? (
                <p className={styles.testOnly} role="status">
                  Only Meta test leads so far: no real form has sent a lead yet
                </p>
              ) : null}
              {configured && catalogue && !pages.length ? (
                <a
                  data-sx-feature="org_setup_sources_connect_facebook"
                  className={kit.go}
                  href="/v1/lead-desk/meta/connect-sources"
                  onClick={add}
                >
                  <Link2 size={18} aria-hidden="true" />
                  Connect Facebook
                </a>
              ) : failed ? (
                <Go
                  feature="org_setup_sources_try_again"
                  onClick={() => void load()}
                >
                  Try again
                </Go>
              ) : !catalogue ? (
                <div
                  className={styles.pagesGhost}
                  aria-label="Loading Pages"
                  aria-busy="true"
                />
              ) : null}
              <MetaAccounts
                pages={pages}
                onChanged={() => void load()}
                onAdd={add}
                onAnother={another}
              />
            </>
          ) : inside === "google" ? (
            <GoogleTile others={others} />
          ) : inside === "sheet" ? (
            <SheetCard others={others} />
          ) : inside === "app" ? (
            <AppSourceCard others={others} />
          ) : inside === "campaigns" ? (
            <CampaignStatuses />
          ) : null}
        </Family>
      </Sheet>
    </Family>
  );
}
