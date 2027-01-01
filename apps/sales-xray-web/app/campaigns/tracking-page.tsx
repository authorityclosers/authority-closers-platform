"use client";

/**
 * Is tracking working?, /reports/campaigns/tracking: the answer first, then the
 * five places data is heard, each with when and by whom. A fault says what is
 * wrong and has the one button that repairs it. A test is always a marked one:
 * it is no lead, no sale, and counts nowhere (lead_desk/tracking.py). Under them
 * the Pixel of each website, what Meta hears and the last events (meta-part.tsx).
 */
import {
  Check,
  FileText,
  Globe,
  ScanEye,
  Send,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { useAppConnect } from "../leads/app-connect";
import { sayMetaNotConnected } from "../leads/meta-connect-words";
import { ago } from "../leads/leads-client";
import { notify } from "../notice-center";
import { SignedOutWelcome } from "../shell/signed-out-welcome";
import { DidntLoad } from "../ui/didnt-load";
import { tick } from "../ui/haptics";
import { Skeleton } from "../ui/kit";
import { useWorkspaceAccess } from "../workspace-access";
import { AdMark } from "./ad-mark";
import {
  CAMPAIGNS_HREF,
  checkTracking,
  GOOGLE_START,
  headline,
  META_START,
  readTest,
  readTracking,
  said,
  savePixel,
  sendTest,
  useRead,
  type Repair,
  type RowKey,
  type TrackingRow,
} from "./campaigns-client";
import {
  CampaignsFrame,
  NotYours,
  useGoogleConnect,
  useManagerPage,
} from "./campaigns-page";
import { GoogleSheet } from "./google-sheet";
import { MetaPart } from "./meta-part";
import { CodeSheet, PixelSheet } from "./tracking-sheets";
import styles from "./tracking.module.css";

const TITLE = "Is tracking working?";
const BACK = { href: CAMPAIGNS_HREF, label: "Campaigns" };

const ICONS: Partial<Record<RowKey, LucideIcon>> = {
  pixel: ScanEye,
  website: Globe,
  forms: FileText,
  conversions: Send,
};

/** "3 h ago, seen by Meta". */
export const heardWords = (row: TrackingRow) =>
  row.lastAt
    ? `Last heard ${ago(row.lastAt)}${row.seenBy ? `, by ${row.seenBy}` : ""}`
    : null;

/** The last test's result stays on the page, so it can be shown to somebody. */
export const testedWords = (row: TrackingRow) =>
  row.tested
    ? `Last test ${row.tested.ok ? "passed" : "failed"}, ${ago(row.tested.at)}`
    : null;

type Doing = { key: RowKey; words: string | null };

function RepairButton({
  repair,
  busy,
  onGoogle,
  onMeta,
  onPixel,
  onUse,
}: {
  repair: Repair;
  busy: boolean;
  onGoogle: (event: React.MouseEvent<HTMLAnchorElement>) => void;
  onMeta: (event: React.MouseEvent<HTMLAnchorElement>) => void;
  onPixel: () => void;
  onUse: (pixel: string) => void;
}) {
  if (repair.kind === "google" || repair.kind === "meta")
    return (
      <a
        className={styles.repair}
        href={repair.kind === "google" ? GOOGLE_START : META_START}
        data-sx-feature="tracking_repair_sign_in"
        onClick={repair.kind === "google" ? onGoogle : onMeta}
      >
        {repair.label}
      </a>
    );
  if (repair.kind === "open") {
    const href = repair.href ?? CAMPAIGNS_HREF;
    return href.startsWith("https://") ? (
      <a
        className={styles.repair}
        href={href}
        target="_blank"
        rel="noreferrer"
        data-sx-feature="tracking_repair_outside"
      >
        {repair.label}
      </a>
    ) : (
      <Link
        className={styles.repair}
        href={href}
        data-sx-feature="tracking_repair_open"
      >
        {repair.label}
      </Link>
    );
  }
  return (
    <button
      type="button"
      className={styles.repair}
      disabled={busy}
      data-sx-feature="tracking_repair_pixel"
      onClick={() => {
        tick();
        if (repair.kind === "use_pixel" && repair.value) onUse(repair.value);
        else onPixel();
      }}
    >
      {repair.label}
    </button>
  );
}

function TrackingBody() {
  const { data, failed, load, put } = useRead(readTracking, "tracking");
  const [doing, setDoing] = useState<Doing | null>(null);
  const [pixel, setPixel] = useState(false);
  const [code, setCode] = useState(false);
  const [picking, setPicking] = useState(false);
  const asked = useRef(false);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  // Meta is asked once per visit when it last heard the Pixel.
  const ask = data?.metaConnected && data.rows[0]?.state !== "off";
  useEffect(() => {
    if (!ask || asked.current) return;
    asked.current = true;
    checkTracking().then(
      (next) => {
        if (here.current) put(next);
      },
      () => undefined,
    );
  }, [ask, put]);
  const google = useGoogleConnect(() => {
    void load();
    setPicking(true);
  });
  const meta = useAppConnect(
    "meta",
    (outcome) => {
      if (outcome.result === "connected") void load();
      else sayMetaNotConnected(outcome);
    },
    META_START,
  );
  const answer = (ok: boolean, title: string, message: string) =>
    notify({
      id: "tracking-test",
      tone: ok ? "success" : "error",
      title,
      message,
      timeout: ok ? 7000 : undefined,
    });
  const test = async (row: TrackingRow, codeTyped?: string) => {
    const offer = row.test;
    if (!offer || offer.kind === "open_site" || doing) return;
    setDoing({ key: row.key, words: null });
    try {
      let result: { ok: boolean; words: string } = { ok: false, words: "" };
      const sent = await sendTest(offer.kind, {
        ...(codeTyped ? { code: codeTyped } : {}),
        ...(offer.kind === "website" && offer.value
          ? { siteId: offer.value }
          : {}),
      });
      result = sent;
      if (sent.waiting && sent.testId) {
        setDoing({ key: row.key, words: sent.words });
        // Meta hands a test lead over within seconds; after a minute the person
        // isn't kept waiting, the lead still comes in by itself.
        for (let turn = 0; turn < 30 && here.current; turn += 1) {
          await new Promise((next) => window.setTimeout(next, 2000));
          // A moment without a connection doesn't undo a test that was sent.
          const now = await readTest(sent.testId).catch(() => null);
          if (!now || now.status === "waiting") continue;
          result = { ok: now.status === "passed", words: now.words };
          break;
        }
      }
      if (!here.current) return;
      answer(
        result.ok,
        result.ok
          ? "The test arrived"
          : sent.waiting && result === sent
            ? "Still on its way"
            : "The test didn't arrive",
        result.words,
      );
      setCode(false);
      void load();
    } catch (reason) {
      if (here.current) answer(false, "The test wasn't sent", said(reason));
    } finally {
      if (here.current) setDoing(null);
    }
  };
  const use = async (id: string | null, everywhere: boolean) => {
    setDoing({ key: "pixel", words: null });
    try {
      const next = await savePixel(id, everywhere);
      put(next);
      setPixel(false);
      notify({
        id: "tracking-pixel",
        tone: "success",
        title: !id
          ? "The Pixel is taken off"
          : next.sites
            ? "Your Pixel is on your website"
            : "Your Pixel is saved",
        message: !id
          ? "Pages stop using it with their next visit."
          : next.sites
            ? "It starts with the next visit to a page that has our line."
            : "It starts once your website has our line.",
        timeout: 6000,
      });
    } catch (reason) {
      answer(false, "The Pixel wasn't saved", said(reason));
    } finally {
      if (here.current) setDoing(null);
    }
  };
  if (!data)
    return failed ? (
      <DidntLoad
        what="Tracking"
        note="Your ads and forms run as before."
        onRetry={() => void load()}
      />
    ) : (
      <TrackingOutline />
    );
  const top = headline(data);
  // What needs someone comes first; the rest keeps its order.
  const rows = [
    ...data.rows.filter((row) => row.state === "fault"),
    ...data.rows.filter((row) => row.state !== "fault"),
  ];
  return (
    <div className={styles.page}>
      <h2 className={styles.answer} data-tone={top.tone}>
        {top.title}
      </h2>
      <ul className={styles.rows}>
        {rows.map((row) => {
          const Icon = ICONS[row.key];
          const busy = doing?.key === row.key;
          const heard = heardWords(row);
          return (
            <li key={row.key} data-state={row.state}>
              <span className={styles.icon} aria-hidden="true">
                {Icon ? (
                  <Icon size={21} />
                ) : (
                  <AdMark platform="google" size={40} />
                )}
              </span>
              <div className={styles.words}>
                <h3>
                  {row.name}
                  {row.state === "working" ? (
                    <Check size={16} strokeWidth={3} aria-label="Works" />
                  ) : row.state === "fault" ? (
                    <TriangleAlert size={16} aria-label="Needs you" />
                  ) : null}
                </h3>
                <p>{row.words}</p>
                {row.fault ? <p className={styles.fault}>{row.fault}</p> : null}
                {heard ? <small>{heard}</small> : null}
                {row.tested ? (
                  <small title={row.tested.words}>{testedWords(row)}</small>
                ) : null}
              </div>
              {row.repair || row.test ? (
                <div className={styles.acts}>
                  {row.repair ? (
                    <RepairButton
                      repair={row.repair}
                      busy={busy}
                      onGoogle={(event) => {
                        if (row.repair?.value !== "account")
                          return google.click(event);
                        event.preventDefault();
                        setPicking(true);
                      }}
                      onMeta={meta}
                      onPixel={() => setPixel(true)}
                      onUse={(id) => void use(id, true)}
                    />
                  ) : null}
                  {row.test?.kind === "open_site" && row.test.value ? (
                    <a
                      className={styles.test}
                      href={row.test.value}
                      target="_blank"
                      rel="noreferrer"
                      title={row.test.note}
                      data-sx-feature="tracking_open_site"
                    >
                      {row.test.label}
                    </a>
                  ) : row.test ? (
                    <button
                      type="button"
                      className={styles.test}
                      disabled={!!doing}
                      title={row.test.note}
                      data-sx-feature="tracking_send_test"
                      onClick={() => {
                        tick();
                        if (row.test?.kind === "conversions") setCode(true);
                        else void test(row);
                      }}
                    >
                      {busy ? "Sending…" : row.test.label}
                    </button>
                  ) : null}
                  {row.key === "pixel" && data.pixel && !row.repair ? (
                    <button
                      type="button"
                      className={styles.test}
                      data-sx-feature="tracking_change_pixel"
                      onClick={() => setPixel(true)}
                    >
                      Change
                    </button>
                  ) : null}
                </div>
              ) : null}
              {busy && doing.words ? (
                <p className={styles.waiting} role="status">
                  {doing.words}
                </p>
              ) : null}
            </li>
          );
        })}
      </ul>
      <p className={styles.fine}>
        A test is marked as a test. It is never counted as a lead or a sale.
      </p>
      <MetaPart round={`${data.pixel}:${data.dataset}:${data.sites}`} />
      <PixelSheet
        open={pixel}
        view={data}
        busy={doing?.key === "pixel"}
        onClose={() => setPixel(false)}
        onSave={(id) => void use(id, true)}
      />
      <CodeSheet
        open={code}
        dataset={data.dataset}
        kept={data.rows.find((row) => row.key === "conversions")?.test?.code}
        busy={doing?.key === "conversions"}
        onClose={() => setCode(false)}
        onSend={(typed) => {
          const row = data.rows.find((item) => item.key === "conversions");
          if (row) void test(row, typed);
        }}
      />
      <GoogleSheet
        open={picking}
        days={30}
        onClose={() => setPicking(false)}
        onDone={() => {
          setPicking(false);
          void load();
        }}
      />
    </div>
  );
}

export function TrackingOutline() {
  return (
    <div className={styles.page} aria-busy="true">
      <span className={styles.srOnly} role="status">
        Loading
      </span>
      <div className={styles.answer} aria-hidden="true">
        <Skeleton width={210} height={34} />
      </div>
      <ul className={styles.rows} aria-hidden="true">
        {[
          "Meta Pixel",
          "Website",
          "Lead forms",
          "Conversions API",
          "Google Ads",
        ].map((name) => (
          <li key={name} data-state="off">
            <span className={styles.icon} />
            <div className={styles.words}>
              <h3>{name}</h3>
              <Skeleton width="80%" height={16} />
              <Skeleton width="45%" height={14} />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function TrackingSkeleton() {
  return (
    <CampaignsFrame authenticated={false} loading title={TITLE} back={BACK}>
      <TrackingOutline />
    </CampaignsFrame>
  );
}

export function TrackingRoute() {
  const state = useManagerPage();
  const access = useWorkspaceAccess();
  if (state === "loading") return <TrackingSkeleton />;
  if (state === "out")
    return (
      <CampaignsFrame authenticated={false} title={TITLE} back={BACK}>
        <SignedOutWelcome
          title="Sign in to check your tracking"
          text="What Meta and Google heard, when, and what to put right."
        />
      </CampaignsFrame>
    );
  return (
    <CampaignsFrame authenticated title={TITLE} back={BACK}>
      {state === "open" ? (
        <TrackingBody
          key={`${access?.context?.personId}:${access?.context?.tenantId}`}
        />
      ) : (
        <NotYours />
      )}
    </CampaignsFrame>
  );
}
