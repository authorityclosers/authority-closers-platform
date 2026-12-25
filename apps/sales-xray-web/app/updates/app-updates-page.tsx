"use client";

/**
 * Settings → App updates (owner, 24 Dec 2026): one state in large words, one
 * button that does something, what is new, and the versions of the two parts.
 */
import {
  ArrowDownToLine,
  Check,
  CloudOff,
  Globe,
  RefreshCw,
  Smartphone,
  Undo2,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useIPhoneApp } from "../in-app-client";
import { namesAndroid } from "../in-app";
import { readVersion } from "../settings/build-line";
import { PhoneLink, PhoneRows, RowsOnDesk } from "../settings/phone-rows";
import type { UpdateNote } from "../shell/updates-client";
import { useShellUpdates } from "../shell/updates-store";
import { Button } from "../ui/kit";
import { oneGreen } from "../ui/one/one";
import { useCanHere } from "../workspace-role";
import styles from "./app-updates.module.css";
import { NEWS, newsFor, type NewsEntry } from "./news";
import { checkedWords, kindOf, say, type Kind } from "./update-state";
import { takeNow, useUploading } from "./updates-host";
import {
  refreshUpdates,
  rereadPhone,
  takeStoreUpdate,
  useAppUpdates,
} from "./use-app-updates";

const ICON: Record<Kind, LucideIcon> = {
  checking: RefreshCw,
  newest: Check,
  waiting: RefreshCw,
  downloading: ArrowDownToLine,
  store: ArrowDownToLine,
  old: Smartphone,
  held: Undo2,
  failed: CloudOff,
};
/** The state colours: green is fine, amber waits for you. */
const TONE: Record<Kind, "good" | "wants" | "calm"> = {
  checking: "calm",
  newest: "good",
  waiting: "good",
  downloading: "good",
  store: "good",
  old: "wants",
  held: "calm",
  failed: "wants",
};
/** Who brings a new app; nothing where the app doesn't say. */
const APP_FROM: Record<string, string | undefined> = {
  play: "Google Play brings new ones",
  direct: "From the download link",
  iphone: "The App Store brings new ones",
};
/** A check takes at least this long to the eye, so its answer is seen. */
const SEEN_MS = 700;
/** Shown at once; the rest stands behind "Older". */
export const NEWS_SHOWN = 5;
/** How often the page asks the phone whether the new pages are down. */
const DOWN_YET_MS = 5_000;

export type NewsRow = Readonly<{
  key: string;
  date: string;
  title: string;
  line: string | null;
}>;

/** What is new, newest first, each once: what these pages brought, and what
 *  the server told before. */
export function newsRows(
  entries: readonly NewsEntry[],
  notes: readonly UpdateNote[],
  iPhone: boolean,
): NewsRow[] {
  const seen = new Set<string>();
  return [
    ...entries.map(({ id, date, title, line }) => ({
      key: `news:${id}`,
      date,
      title,
      line,
    })),
    ...notes
      .filter((note) => !note.draft)
      .map((note) => ({
        key: note.key,
        date: note.date.slice(0, 10),
        title: note.title.trim(),
        line:
          note.items[0] && note.items[0] !== note.title ? note.items[0] : null,
      })),
  ]
    .filter(({ title, line }) => {
      if (!title || seen.has(title)) return false;
      if (iPhone && namesAndroid(`${title} ${line ?? ""}`)) return false;
      seen.add(title);
      return true;
    })
    .sort((a, b) => b.date.localeCompare(a.date));
}

function dayWords(date: string): string {
  const at = new Date(`${date.slice(0, 10)}T12:00:00`);
  return Number.isNaN(at.getTime())
    ? ""
    : at.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
}

export function AppUpdatesPage() {
  const facts = useAppUpdates();
  const uploading = useUploading();
  const iPhone = useIPhoneApp();
  const can = useCanHere();
  const updates = useShellUpdates();
  const [asking, setAsking] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [release, setRelease] = useState<string | null>(null);

  useEffect(() => {
    void refreshUpdates();
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    let alive = true;
    void readVersion(facts.own).then((found) => {
      if (alive) setRelease(found);
    });
    return () => {
      alive = false;
    };
  }, [facts.own]);

  // Reading the news here is seeing it: the bell counts it no more.
  const { notes, markSeen } = updates;
  const news = newsRows(newsFor(can, NEWS), notes, iPhone);
  const marked = useRef("");
  useEffect(() => {
    const fresh = notes.filter((note) => !note.seen).map((note) => note.key);
    if (!fresh.length || marked.current === fresh.join()) return;
    marked.current = fresh.join();
    void markSeen(fresh).catch(() => undefined);
  }, [notes, markSeen]);

  // On its way: say so as soon as it is here.
  const coming = kindOf(facts) === "downloading";
  useEffect(() => {
    if (!coming) return;
    const timer = window.setInterval(() => void rereadPhone(), DOWN_YET_MS);
    return () => window.clearInterval(timer);
  }, [coming]);

  const check = async () => {
    setAsking(true);
    const from = Date.now();
    await refreshUpdates(true).catch(() => undefined);
    await new Promise((done) =>
      window.setTimeout(done, Math.max(0, SEEN_MS - (Date.now() - from))),
    );
    setNow(Date.now());
    setAsking(false);
  };
  return (
    <AppUpdatesView
      facts={facts}
      asking={asking}
      now={now}
      release={release}
      news={news}
      onTake={() => void takeNow(facts, uploading)}
      onStore={() => void takeStoreUpdate(facts)}
      onCheck={() => void check()}
    />
  );
}

export function AppUpdatesView({
  facts,
  asking = false,
  now,
  release = null,
  news,
  onTake,
  onStore,
  onCheck,
}: {
  facts: ReturnType<typeof useAppUpdates>;
  /** A check the person asked for is under way. */
  asking?: boolean;
  now: number;
  /** The release's number, where the server publishes one. */
  release?: string | null;
  news: readonly NewsRow[];
  onTake: () => void;
  onStore: () => void;
  onCheck: () => void;
}) {
  const [older, setOlder] = useState(false);
  const kind: Kind = asking ? "checking" : kindOf(facts);
  const said = say(kind, facts);
  // The button keeps its place while a check runs.
  const button =
    said.action ?? (kind === "checking" ? say("newest", facts).action : null);
  const Icon = ICON[kind];
  const serving = facts.shell?.on ? facts.shell.live?.serving : null;
  const pages =
    (serving && serving !== "app" ? serving : release) ??
    facts.own?.slice(0, 7) ??
    null;
  const checked = checkedWords(facts.checkedAt, now);
  return (
    <div {...oneGreen(styles.page)}>
      <section
        className={styles.hero}
        data-tone={TONE[kind]}
        data-update-state={kind}
        aria-live="polite"
      >
        <span className={styles.haze} aria-hidden="true" />
        <span
          className={styles.mark}
          data-turns={kind === "checking" || undefined}
          aria-hidden="true"
        >
          <Icon size={26} strokeWidth={2.3} />
        </span>
        <h2 className={styles.title}>{said.title}</h2>
        <p className={styles.line}>{said.line}</p>
        {button ? (
          <Button
            variant={button.does === "check" ? "secondary" : "primary"}
            className={styles.button}
            disabled={kind === "checking"}
            data-sx-feature={`app_updates_${button.does}`}
            onClick={() => {
              if (button.does === "take") onTake();
              else if (button.does === "store") onStore();
              else onCheck();
            }}
          >
            {button.label}
          </Button>
        ) : null}
        <p className={styles.checked}>{checked ?? "Not checked yet"}</p>
      </section>
      <RowsOnDesk>
        {news.length ? (
          <PhoneRows label="What’s new">
            {(older ? news : news.slice(0, NEWS_SHOWN)).map((entry) => (
              <li key={entry.key} className={styles.news}>
                <strong>{entry.title}</strong>
                <time dateTime={entry.date}>{dayWords(entry.date)}</time>
                {entry.line ? <p>{entry.line}</p> : null}
              </li>
            ))}
            {!older && news.length > NEWS_SHOWN ? (
              <li className={styles.older}>
                <button
                  type="button"
                  data-sx-feature="app_updates_older"
                  onClick={() => setOlder(true)}
                >
                  Older
                </button>
              </li>
            ) : null}
          </PhoneRows>
        ) : null}
        {pages || facts.app ? (
          <PhoneRows
            label={facts.place === "website" ? "Your version" : "On this phone"}
          >
            {pages ? (
              <PhoneLink
                icon={Globe}
                title={facts.place === "website" ? "Sales XRay" : "Screens"}
                value={pages}
              />
            ) : null}
            {facts.app ? (
              <PhoneLink
                icon={Smartphone}
                title="App"
                sub={
                  APP_FROM[
                    facts.place === "iphone"
                      ? "iphone"
                      : (facts.app.store ?? "")
                  ]
                }
                value={facts.app.version}
              />
            ) : null}
          </PhoneRows>
        ) : null}
      </RowsOnDesk>
    </div>
  );
}
