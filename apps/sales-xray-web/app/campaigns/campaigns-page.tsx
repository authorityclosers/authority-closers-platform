"use client";

/**
 * Campaigns, /reports/campaigns (owner, 26 Dec 2026: "Marketing campaigns"): the
 * one sentence first, what to stop and what to give more, said only when the
 * numbers can carry it; then Meta and Google side by side; then every campaign.
 * For those who run the company's ads: owner, admins and sales managers.
 */
import {
  ChevronRight,
  Lock,
  PhoneCall,
  RadioTower,
  RotateCw,
  TriangleAlert,
} from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { AcquisitionShell } from "../acquisition-shell";
import { useAppConnect } from "../leads/app-connect";
import { sayMetaNotConnected } from "../leads/meta-connect-words";
import { ago } from "../leads/leads-client";
import { notify } from "../notice-center";
import { SignedOutWelcome } from "../shell/signed-out-welcome";
import { useDesk } from "../ui/desk";
import { DidntLoad } from "../ui/didnt-load";
import { tick } from "../ui/haptics";
import { Empty, PageHeader, Segmented, Skeleton } from "../ui/kit";
import { useWorkspaceAccess } from "../workspace-access";
import {
  campaignLine,
  CAMPAIGNS_HREF,
  count,
  GOOGLE_START,
  headline,
  META_START,
  NAMES,
  readBoard,
  readTracking,
  refreshBoard,
  rupees,
  said,
  sentence,
  TRACKING_HREF,
  useRead,
  type Board,
  type CampaignView,
  type Days,
  type Platform,
} from "./campaigns-client";
import { AdMark } from "./ad-mark";
import styles from "./campaigns.module.css";
import { useCampaignsDoor } from "./campaigns-door";
import { GoogleSheet } from "./google-sheet";
import { Streams } from "./streams";

const TITLE = "Campaigns";
const BACK = { href: "/reports", label: "Results" };

/** What Google's sign-in came back with, when it didn't connect. */
export const GOOGLE_BACK: Record<string, { title: string; message: string }> = {
  cancelled: {
    title: "Google wasn't connected",
    message: "The sign-in was closed. Nothing changed.",
  },
  noaccounts: {
    title: "No Google Ads account there",
    message: "Sign in with the Google account that runs your ads.",
  },
  failed: {
    title: "Google didn't finish connecting",
    message: "Try once more.",
  },
};

/** Continue with Google, from this page and back to it, on the web and in the app. */
export function useGoogleConnect(connected: () => void) {
  const hear = (result: string, message?: string) => {
    if (result === "connected") return connected();
    const words = GOOGLE_BACK[result] ?? GOOGLE_BACK.failed;
    notify({
      id: "campaigns-google",
      tone: result === "cancelled" ? "info" : "error",
      title: words.title,
      message: message ?? words.message,
    });
  };
  const click = useAppConnect(
    "google",
    ({ result, message }) => hear(result, message),
    GOOGLE_START,
  );
  return { click, hear };
}

function Sentence({ board }: { board: Board }) {
  const words = sentence(board);
  return (
    <section className={styles.say} aria-label="What to do">
      <div className={styles.sentence}>
        {words.title.map((part) => (
          <p key={part.text}>
            <strong
              data-tone={part.tone}
              data-long={part.text.length > 44 || undefined}
            >
              {part.text}
            </strong>
            {part.fact ? <span>{part.fact}</span> : null}
          </p>
        ))}
      </div>
      {words.note ? <p className={styles.note}>{words.note}</p> : null}
      {words.link ? (
        <Link
          className={styles.doIt}
          href={words.link.href}
          data-sx-feature="campaigns_call_waiting"
          onClick={() => tick()}
        >
          <PhoneCall size={18} aria-hidden="true" />
          {words.link.label}
        </Link>
      ) : null}
    </section>
  );
}

const MARK = { stop: "Stop", feed: "Give more" } as const;

function markOf(board: Board, item: CampaignView): keyof typeof MARK | null {
  if (item.key === board.advice.stop) return "stop";
  return item.key === board.advice.feed ? "feed" : null;
}

const each = (item: CampaignView, amount: number | null) =>
  amount === null ? "none" : rupees({ currency: item.spend.currency, amount });

function Campaigns({ board }: { board: Board }) {
  const desk = useDesk();
  const { campaigns } = board;
  if (!campaigns.length) return null;
  if (desk)
    return (
      <section className={styles.all} aria-labelledby="campaigns-all">
        <h2 id="campaigns-all">Every campaign</h2>
        <div className={styles.slab}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th scope="col">Campaign</th>
                <th scope="col">Spent</th>
                <th scope="col">Leads</th>
                <th scope="col">Good</th>
                <th scope="col">Sales</th>
                <th scope="col">A good lead costs</th>
                <th scope="col">A sale costs</th>
              </tr>
            </thead>
            <tbody>
              {campaigns.map((item) => {
                const mark = markOf(board, item);
                return (
                  <tr key={item.key}>
                    <th scope="row">
                      <span className={styles.named}>
                        <AdMark platform={item.platform} size={28} />
                        <span>
                          {item.name}
                          {mark ? <em data-tone={mark}>{MARK[mark]}</em> : null}
                        </span>
                      </span>
                    </th>
                    <td>{rupees(item.spend)}</td>
                    <td>{count(item.leads)}</td>
                    <td>{count(item.good)}</td>
                    <td>{count(item.sales)}</td>
                    <td data-main="">{each(item, item.perGood)}</td>
                    <td>{each(item, item.perSale)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    );
  return (
    <section className={styles.all} aria-labelledby="campaigns-all">
      <h2 id="campaigns-all">Every campaign</h2>
      <ul className={styles.slab}>
        {campaigns.map((item) => {
          const mark = markOf(board, item);
          return (
            <li key={item.key} className={styles.row}>
              <AdMark platform={item.platform} size={34} />
              <span className={styles.what}>
                <strong>{item.name}</strong>
                {mark ? <em data-tone={mark}>{MARK[mark]}</em> : null}
                <small>{campaignLine(item)}</small>
              </span>
              <span className={styles.cost}>
                {item.perGood === null ? (
                  <small>no good lead</small>
                ) : (
                  <>
                    <b>{each(item, item.perGood)}</b>
                    <small>a good lead</small>
                  </>
                )}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** One line about tracking, so nobody trusts numbers that aren't heard. */
function TrackingDoor() {
  const { data } = useRead(readTracking, "door");
  const answer = data ? headline(data) : null;
  const fault = answer?.tone === "fault";
  return (
    <Link
      className={styles.door}
      href={TRACKING_HREF}
      data-fault={fault ? "" : undefined}
      data-sx-feature="campaigns_tracking_open"
      onClick={() => tick()}
    >
      <span aria-hidden="true">
        {fault ? <TriangleAlert size={20} /> : <RadioTower size={20} />}
      </span>
      <strong>Is tracking working?</strong>
      {answer ? <small>{answer.title}</small> : null}
      <ChevronRight size={18} aria-hidden="true" />
    </Link>
  );
}

function CampaignsBody({ first }: { first?: string | null }) {
  const [days, setDays] = useState<Days>(30);
  const shown = useRef(days);
  useEffect(() => {
    shown.current = days;
  }, [days]);
  const { data, failed, load, put } = useRead(
    () => readBoard(days),
    String(days),
    // The other days didn't load: back to the ones on screen, never old numbers
    // under a new name.
    (kept) => {
      if (kept.days === shown.current) return;
      setDays(kept.days);
      notify({
        id: "campaigns-days",
        tone: "error",
        title: "The other days didn't load",
        message: "Check your connection and try again.",
      });
    },
  );
  const [picking, setPicking] = useState(
    first === "connected" || first === "choose",
  );
  const [reading, setReading] = useState(false);
  const router = useRouter();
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
  useEffect(() => {
    if (!first) return;
    if (first !== "connected" && first !== "choose") google.hear(first);
    // Said once: a reload or Back doesn't say it again.
    router.replace(CAMPAIGNS_HREF, { scroll: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the address, once
  }, [first]);
  const again = async () => {
    setReading(true);
    try {
      const next = await refreshBoard(days);
      // Other days were picked while the platforms answered: those are read again.
      if (shown.current === days) put(next);
      else void load();
    } catch (reason) {
      notify({
        id: "campaigns-refresh",
        tone: "error",
        title: "The costs weren't read",
        message: said(reason),
      });
    } finally {
      setReading(false);
    }
  };
  if (!data)
    return failed ? (
      <DidntLoad
        what="Your campaigns"
        note="Your ads run as before."
        onRetry={() => void load()}
      />
    ) : (
      <CampaignsOutline />
    );
  const on = data.platforms.filter((item) => item.state === "on");
  const readAt = on
    .map((item) => item.readAt)
    .filter((at): at is string => !!at)
    .sort()[0];
  const unnamed = data.platforms.filter((item) => item.unnamed > 0);
  const connect = (platform: Platform, state: string) =>
    state === "off" ? (
      <small>Not here yet</small>
    ) : platform === "google" && state === "choose" ? (
      <button
        type="button"
        className={styles.connect}
        data-sx-feature="campaigns_google_choose"
        onClick={() => setPicking(true)}
      >
        Pick account
      </button>
    ) : (
      <a
        className={styles.connect}
        href={platform === "google" ? GOOGLE_START : META_START}
        data-sx-feature={
          platform === "google"
            ? "campaigns_google_connect"
            : "campaigns_meta_connect"
        }
        onClick={platform === "google" ? google.click : meta}
      >
        Connect
      </a>
    );
  return (
    <div className={styles.page}>
      {/* Nothing connected: no days to pick from. */}
      {on.length ? (
        <div className={styles.bar}>
          <Segmented
            label="Days"
            items={[
              { key: "7", label: "7 days" },
              { key: "30", label: "30 days" },
            ]}
            value={String(days) as "7" | "30"}
            onChange={(next) => setDays(next === "7" ? 7 : 30)}
            data-sx-feature="campaigns_days"
            telemetryValues={{ "7": "days_7", "30": "days_30" }}
          />
          <button
            type="button"
            className={styles.again}
            disabled={reading}
            aria-label="Read what your ads cost now"
            data-busy={reading ? "" : undefined}
            data-sx-feature="campaigns_refresh"
            onClick={() => void again()}
          >
            <span>{readAt ? ago(readAt) : "not read yet"}</span>
            <RotateCw size={16} aria-hidden="true" />
          </button>
        </div>
      ) : null}
      <div
        className={styles.top}
        data-old={data.days !== days ? "" : undefined}
      >
        <Sentence board={data} />
        <Streams platforms={data.platforms} connect={connect} />
      </div>
      {on
        .filter((item) => item.problem)
        .map((item) => (
          <div key={item.platform} className={styles.problem} role="status">
            <AdMark platform={item.platform} size={30} />
            <p>{item.problem}</p>
            <a
              href={item.platform === "google" ? GOOGLE_START : META_START}
              data-sx-feature="campaigns_problem_connect"
              onClick={item.platform === "google" ? google.click : meta}
            >
              Continue
            </a>
          </div>
        ))}
      <Campaigns board={data} />
      <TrackingDoor />
      {data.campaigns.length ? (
        <p className={styles.fine}>
          A good lead got as far as “Interested” or further. Junk never counts.
          {unnamed.map((item) => (
            <span key={item.platform}>
              {" "}
              {count(item.unnamed)} {item.unnamed === 1 ? "lead" : "leads"} came
              from {NAMES[item.platform]} without a campaign’s name.
            </span>
          ))}
        </p>
      ) : null}
      <GoogleSheet
        // Not signed in with Google yet: Connect is the way, not an empty list.
        open={
          picking &&
          data.platforms.some(
            (item) =>
              item.platform === "google" &&
              (item.state === "choose" || item.state === "on"),
          )
        }
        days={days}
        onClose={() => setPicking(false)}
        onDone={(board) => {
          // Other days were picked while Google answered: those are read again.
          if (board.days === shown.current) put(board);
          else void load();
          setPicking(false);
        }}
      />
    </div>
  );
}

export function CampaignsOutline() {
  return (
    <div className={styles.page} aria-busy="true">
      <span className={styles.srOnly} role="status">
        Loading
      </span>
      <div className={styles.bar} aria-hidden="true">
        <Skeleton width={164} height={40} />
        <Skeleton width={92} height={20} />
      </div>
      <div className={styles.top} aria-hidden="true">
        <div className={styles.say}>
          <Skeleton width="78%" height={36} />
          <Skeleton width="60%" height={18} />
        </div>
        <div className={styles.streams}>
          {(["meta", "google"] as const).map((platform) => (
            <div
              key={platform}
              className={styles.side}
              data-platform={platform}
            >
              <header>
                <AdMark platform={platform} size={30} />
                <h2>{NAMES[platform]}</h2>
              </header>
              <p className={styles.spent}>
                <Skeleton width={96} height={28} />
              </p>
              <div className={styles.fall} data-still="" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function CampaignsFrame({
  authenticated,
  loading,
  title = TITLE,
  back = BACK,
  children,
}: {
  authenticated: boolean;
  loading?: boolean;
  title?: string;
  back?: { href: string; label: string };
  children: React.ReactNode;
}) {
  return (
    <AcquisitionShell
      authenticated={authenticated}
      loading={loading}
      active="dashboard"
      pageName={title}
    >
      <div className={styles.pageHead}>
        <PageHeader
          title={title}
          titleInBar
          back={back}
          data-sx-feature="campaigns_page_back"
        />
      </div>
      {children}
    </AcquisitionShell>
  );
}

export function CampaignsSkeleton() {
  return (
    <CampaignsFrame authenticated={false} loading>
      <CampaignsOutline />
    </CampaignsFrame>
  );
}

/** Signed in, still being read, or somebody this page isn't for. */
export function useManagerPage(): "loading" | "out" | "closed" | "open" {
  const access = useWorkspaceAccess();
  const door = useCampaignsDoor();
  if (
    access?.authenticated === true &&
    access.status === "ready" &&
    access.context
  )
    return door ? "open" : "closed";
  return !access || access.authenticated === null || access.status === "loading"
    ? "loading"
    : "out";
}

export function NotYours() {
  return (
    <Empty
      icon={Lock}
      title="Your owner sees this page"
      text="It shows what the company pays for its ads."
    />
  );
}

export function CampaignsRoute() {
  const state = useManagerPage();
  const access = useWorkspaceAccess();
  const back = useSearchParams().get("google");
  if (state === "loading") return <CampaignsSkeleton />;
  if (state === "out")
    return (
      <CampaignsFrame authenticated={false}>
        <SignedOutWelcome
          title="Sign in to see which ad brings customers"
          text="What Meta and Google cost, beside the leads and sales they brought."
        />
      </CampaignsFrame>
    );
  return (
    <CampaignsFrame authenticated>
      {state === "open" ? (
        <CampaignsBody
          key={`${access?.context?.personId}:${access?.context?.tenantId}`}
          first={back}
        />
      ) : (
        <NotYours />
      )}
    </CampaignsFrame>
  );
}
