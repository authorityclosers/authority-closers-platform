// Ported from Vitals OS (Vitals Technology Pvt Ltd) ui-shell/kit, eb359fae4, for Authority Closers Sales X-Ray under the owner's instruction of 11 Dec 2026.
"use client";

import { ChevronDown, MessageSquare, Phone, UserRound } from "lucide-react";
import { useSearchParams } from "next/navigation";
import {
  Suspense,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { callIdFromPath, callPath } from "../analysis-routes";
import { ScreenLink } from "../shell/screen-link";
import styles from "./shell.module.css";

type RecentKind = "lead" | "call" | "chat";
type Recent = Readonly<{
  href: string;
  title: string;
  kind: RecentKind;
  at: number;
}>;
type CallRow = { href: string; title: string; content: ReactNode };
const STORAGE = "sx.vshell.recents";
const CHANGED = "sx:vshell-recents";
const LIMIT = 5;
const EMPTY: readonly Recent[] = [];
let cache: { raw: string | null; list: readonly Recent[] } = {
  raw: null,
  list: EMPTY,
};
const snapshotOnServer = () => EMPTY;

function read(key: string): readonly Recent[] {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(key);
  } catch {}
  if (raw === cache.raw) return cache.list;
  let list = EMPTY;
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed))
      list = parsed
        .filter(
          (item): item is Recent =>
            typeof item?.href === "string" &&
            /^\/(?!\/)/.test(item.href) &&
            typeof item?.title === "string" &&
            typeof item?.at === "number" &&
            Number.isFinite(item.at) &&
            Math.abs(item.at) <= 8.64e15 &&
            ["call", "chat", "lead"].includes(item.kind),
        )
        .slice(0, LIMIT);
  } catch {}
  cache = { raw, list };
  return list;
}

function write(key: string, list: readonly Recent[]) {
  try {
    localStorage.setItem(key, JSON.stringify(list));
    window.dispatchEvent(new Event(CHANGED));
  } catch {}
}

export function removeDesktopRecent(scope: string, href: string) {
  const key = `${STORAGE}.${scope}`;
  write(
    key,
    read(key).filter((item) => item.href !== href),
  );
}

function subscribe(change: () => void) {
  window.addEventListener(CHANGED, change);
  window.addEventListener("storage", change);
  return () => {
    window.removeEventListener(CHANGED, change);
    window.removeEventListener("storage", change);
  };
}

export function useDesktopRecentItems(scope: string | null | undefined) {
  return useSyncExternalStore(
    subscribe,
    () => (scope ? read(`${STORAGE}.${scope}`) : EMPTY),
    snapshotOnServer,
  );
}

function recentAge(at: number) {
  const minutes = Math.max(0, Math.round((Date.now() - at) / 60000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1440) return `${Math.round(minutes / 60)}h`;
  return `${Math.round(minutes / 1440)}d`;
}

function recordAddress(): Pick<Recent, "href" | "kind"> | null {
  const { pathname, search, hash } = window.location;
  const query = new URLSearchParams(search);
  const fragment = new URLSearchParams(hash.slice(1));
  const call =
    callIdFromPath(pathname) ??
    (pathname === "/"
      ? callIdFromPath(callPath(query.get("call") ?? ""))
      : null);
  if (call) return { kind: "call", href: callPath(call) };
  const lead =
    pathname === "/leads" ? (fragment.get("lead") ?? query.get("lead")) : null;
  if (lead && /^[\w-]+$/.test(lead))
    return { kind: "lead", href: `/leads?lead=${lead}` };
  const chat = pathname === "/chats" ? fragment.get("chat") : null;
  if (chat && /^[\w:-]+$/.test(chat))
    return { kind: "chat", href: `/chats#chat=${chat}` };
  return null;
}

type Props = {
  scope: string;
  pathname: string | null;
  calls: readonly CallRow[];
};
function Recents({ scope, pathname, calls }: Props) {
  const search = useSearchParams()?.toString() ?? "";
  const key = `${STORAGE}.${scope}`;
  const items = useDesktopRecentItems(scope);
  const [open, setOpen] = useState(true);
  const visit = useRef<{ key: string; href: string; title: string } | null>(
    null,
  );
  const callsRef = useRef(calls);
  useEffect(() => {
    callsRef.current = calls;
  }, [calls]);
  useEffect(() => {
    const main = document.getElementById("main-content");
    if (
      !main ||
      !pathname ||
      !(
        /^\/(analysis\/calls|leads|chats)(?:\/|$)/.test(pathname) ||
        pathname === "/"
      )
    )
      return;
    const track = () => {
      const recent = recordAddress();
      if (!recent) {
        visit.current = null;
        return;
      }
      let title: string | undefined;
      if (recent.kind === "chat") {
        title = main
          .querySelector('[aria-label^="Chat with "]')
          ?.getAttribute("aria-label")
          ?.slice("Chat with ".length);
      } else if (recent.kind === "lead") {
        title =
          main
            .querySelector("section[aria-label]:has(> * > h2) > * > h2")
            ?.textContent?.trim() ??
          document
            .querySelector(
              'section[aria-label]:has(button[aria-label="Close this lead"]) h2',
            )
            ?.textContent?.trim();
      } else {
        title = callsRef.current.find(
          (call) => call.href === recent.href,
        )?.title;
      }
      const name =
        title ||
        { call: "Sales call", lead: "Lead", chat: "Chat" }[recent.kind];
      if (
        visit.current?.key === key &&
        visit.current.href === recent.href &&
        visit.current.title === name
      )
        return;
      visit.current = { key, href: recent.href, title: name };
      write(
        key,
        [
          { ...recent, title: name, at: Date.now() },
          ...read(key).filter((item) => item.href !== recent.href),
        ].slice(0, LIMIT),
      );
    };
    const observer = new MutationObserver(track);
    observer.observe(main, {
      subtree: true,
      childList: true,
      characterData: true,
    });
    window.addEventListener("hashchange", track);
    window.addEventListener("popstate", track);
    track();
    return () => {
      observer.disconnect();
      window.removeEventListener("hashchange", track);
      window.removeEventListener("popstate", track);
    };
  }, [key, pathname, search]);

  return (
    <section className={styles.recents} aria-label="Recent records">
      <div className={styles.recentsHeader}>
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
        >
          <span>Recents</span>
          <ChevronDown size={14} aria-hidden="true" />
        </button>
        {items.length ? (
          <button type="button" onClick={() => write(key, [])}>
            Clear
          </button>
        ) : null}
      </div>
      {open ? (
        <div className={styles.recentsList}>
          {items.length ? (
            items.map((recent) => {
              const call =
                recent.kind === "call" &&
                calls.find((row) => row.href === recent.href);
              if (call) return <div key={recent.href}>{call.content}</div>;
              const Icon =
                recent.kind === "lead"
                  ? UserRound
                  : recent.kind === "chat"
                    ? MessageSquare
                    : Phone;
              return (
                <ScreenLink
                  key={recent.href}
                  href={recent.href}
                  className={styles.recentItem}
                  prefetch={false}
                  title={recent.title}
                >
                  <Icon size={15} strokeWidth={1.75} aria-hidden="true" />
                  <span>{recent.title}</span>
                  <time dateTime={new Date(recent.at).toISOString()}>
                    {recentAge(recent.at)}
                  </time>
                </ScreenLink>
              );
            })
          ) : (
            <p className={styles.recentsEmpty}>
              Leads, calls and chats you open will appear here.
            </p>
          )}
        </div>
      ) : null}
    </section>
  );
}

export function DesktopRecents(props: Props) {
  return (
    <Suspense fallback={null}>
      <Recents {...props} />
    </Suspense>
  );
}
