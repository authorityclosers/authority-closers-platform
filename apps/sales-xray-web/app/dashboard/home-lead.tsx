"use client";

/**
 * Home opens its leads where you are (owner, 15 Nov 2026: "it redirects to the
 * Leads page, then opens something; that's a bad design"). A tile opens its
 * list in a sheet over Home; a lead, or Call, opens the lead's own sheet over
 * Home, the call started there. Leads is one tap away at the list's foot.
 */

import { LeadComing } from "../leads/lead-coming";
import { useDesktopUi } from "../shell/calm/desktop-ui";
import { ChevronRight, Phone } from "lucide-react";
import Link from "next/link";
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";

import { displayName } from "../display-name";
import { takeHandedLead, type LeadShown } from "../leads/lead-handoff";
import type { LeadIntent } from "../leads/lead-sheet";
import {
  readLeadAhead,
  readLeads,
  readTasks,
  setAheadScope,
  type Desk,
  type LeadRow,
  type ListMore,
  type ListedTask,
} from "../leads/leads-client";
import { late } from "../ui/late";
import { ReadyParts } from "../ui/ready-parts";
import { Sheet } from "../ui/sheet";
import { identityOf } from "../calls-cache";
import { savingData } from "../shell/route-prefetch";
import { useWorkspaceAccess } from "../workspace-access";
import { onWorkspaceChange } from "../workspace-change";
import { plainPath } from "../plain-path";
import styles from "./home-lead.module.css";

// The lead's own sheet comes after Home, once Home is on screen and quiet
// (23 Dec 2026): Home opens without it, and a tap finds it ready.
const LeadSheet = late(
  () => import("../leads/lead-sheet").then((module) => module.LeadSheet),
  LeadComing,
);
const TAPPED = [LeadSheet];
/** How many of the leads on Home are read before a finger is on one. */
const AHEAD_ON_HOME = 3;

type Opener = {
  lead: (
    leadId: string,
    intent?: LeadIntent | null,
    shown?: LeadShown | null,
  ) => void;
  list: (title: string, href: string) => void;
};

const HomeLead = createContext<Opener | null>(null);

/** Open a lead or a tile's list on Home; null outside Home (then links go to Leads). */
export function useHomeLead(): Opener | null {
  return useContext(HomeLead);
}

/** An address of the Leads page, as Home's sheets ask for it; null for any other page. */
const leadsAddress = (url: URL) =>
  plainPath(url.pathname) === "/leads" ? `/leads${url.search}` : null;

/** The list a Leads address stands for: its side, view and stage. */
function moreFrom(href: string): ListMore | "tasks" {
  const url = new URL(href, "https://x.invalid");
  if (url.searchParams.get("tab") === "tasks") return "tasks";
  const get = (key: string) => url.searchParams.get(key);
  return {
    // No side in a Home address means Inbound (leadsHref names every side).
    side: (get("side") ?? "inbound") as ListMore["side"],
    view: get("view") as ListMore["view"],
    step: get("step"),
    when: get("when") as ListMore["when"],
  };
}

export function HomeLeadHost({
  me,
  onChanged,
  children,
}: {
  me: Desk["me"] | null;
  onChanged: () => void;
  children: ReactNode;
}) {
  const calm = useDesktopUi();
  const identity = identityOf(useWorkspaceAccess()?.context);
  // Read once each: a finger on one later reads it again.
  const warmed = useRef(new Set<string>());
  useLayoutEffect(() => {
    warmed.current.clear();
    setAheadScope(identity);
  }, [identity]);
  const [lead, setLead] = useState<{
    id: string;
    intent: LeadIntent | null;
    shown: LeadShown | null;
  } | null>(null);
  const [list, setList] = useState<{ title: string; href: string } | null>(
    null,
  );
  const opener = useMemo<Opener>(
    () => ({
      lead: (id, intent = null, shown = null) => {
        readLeadAhead(id, calm);
        setList(null);
        setLead({ id, intent, shown });
      },
      list: (title, href) => setList({ title, href }),
    }),
    [calm],
  );
  // Every lead link and tile on Home opens here, whoever drew it: a tap on
  // "/leads?lead=<id>" opens that lead over Home; a tile opens its list. A
  // Call handed over on the same tap (handOverLead) becomes this sheet's call.
  const area = useRef<HTMLDivElement>(null);
  const onClickCapture = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey) return;
    const anchor = (event.target as Element).closest?.("a[href]");
    if (!(anchor instanceof HTMLAnchorElement)) return;
    const url = new URL(anchor.href, location.href);
    const list = leadsAddress(url);
    if (list === null) return;
    if (anchor.hasAttribute("data-card")) {
      event.preventDefault();
      const label =
        anchor.querySelector(":scope > span:nth-child(2)")?.textContent ?? "";
      opener.list(label.trim() || "Leads", list);
      return;
    }
    const id = url.searchParams.get("lead");
    if (!id) return;
    event.preventDefault();
    window.setTimeout(() => {
      const handed = takeHandedLead();
      opener.lead(
        id,
        handed?.leadId === id
          ? handed.call
            ? "call"
            : handed.log
              ? "log"
              : null
          : null,
        handed?.leadId === id ? handed : null,
      );
    }, 0);
  };
  // Snappy: the leads on screen are read ahead, so the one tapped opens at
  // once; a finger landing on one starts it at once if it isn't yet.
  useEffect(() => {
    const warm = () => {
      for (const tile of area.current?.querySelectorAll<HTMLAnchorElement>(
        "a[data-card]",
      ) ?? []) {
        const list = leadsAddress(new URL(tile.href, location.href));
        if (list !== null) void readTileList(list, calm).catch(() => undefined);
      }
      if (savingData()) return;
      const seen = warmed.current;
      for (const anchor of area.current?.querySelectorAll<HTMLAnchorElement>(
        'a[href*="lead="]',
      ) ?? []) {
        const id = new URL(anchor.href, location.href).searchParams.get("lead");
        if (id && !seen.has(id) && seen.size < AHEAD_ON_HOME) {
          seen.add(id);
          readLeadAhead(id, calm);
        }
      }
    };
    const timer = window.setTimeout(warm, 1200);
    return () => window.clearTimeout(timer);
  });
  const onPointerDownCapture = (event: React.PointerEvent<HTMLDivElement>) => {
    const anchor = (event.target as Element).closest?.('a[href*="lead="]');
    if (!(anchor instanceof HTMLAnchorElement)) return;
    const id = new URL(anchor.href, location.href).searchParams.get("lead");
    if (!id) return;
    readLeadAhead(id, calm);
    void LeadSheet.load();
  };
  return (
    <HomeLead.Provider value={opener}>
      <div
        ref={area}
        style={{ display: "contents" }}
        onClickCapture={onClickCapture}
        onPointerDownCapture={onPointerDownCapture}
      >
        {children}
      </div>
      <TileSheet
        open={list !== null}
        title={list?.title ?? ""}
        href={list?.href ?? null}
        onClose={() => setList(null)}
        onLead={opener.lead}
      />
      {lead ? (
        <LeadSheet
          framed="sheet"
          leadId={lead.id}
          me={me}
          intent={lead.intent}
          shown={lead.shown}
          onClose={() => setLead(null)}
          onChanged={onChanged}
        />
      ) : null}
      <ReadyParts parts={TAPPED} />
    </HomeLead.Provider>
  );
}

type Row = LeadShown & {
  id: string;
  leadId: string | null;
  name: string;
  line: string;
};
type List = { rows: Row[]; total: number };

/** Each tile's list, read once when Home opens and kept a minute, so a tap
 *  shows it at once (owner, 15 Nov 2026: "it should feel snappy"). */
const lists = new Map<string, { at: number; read: Promise<List> }>();
// They are this workspace's leads.
onWorkspaceChange(() => lists.clear());

export function readTileList(href: string, fresh = false): Promise<List> {
  const key = fresh ? `fresh:${href}` : href;
  const kept = lists.get(key);
  if (kept && Date.now() - kept.at < 60_000) return kept.read;
  const more = moreFrom(href);
  const read: Promise<List> =
    more === "tasks"
      ? readTasks("today").then((page) => ({
          total: page.tasks.length,
          rows: page.tasks.map((task: ListedTask) => ({
            id: task.task_id,
            leadId: task.lead_id,
            name: task.lead_name ? displayName(task.lead_name) : "Your task",
            line: String((task as { title?: string }).title ?? "Task"),
          })),
        }))
      : readLeads({
          scope: "mine",
          more: fresh ? { ...more, fresh: "1" } : more,
        }).then((page) => ({
          total: page.total,
          rows: page.leads.map((row: LeadRow) => ({
            id: row.lead_id,
            leadId: row.lead_id,
            revision: row.revision,
            name: displayName(row.name),
            line: [row.stage_label, row.source_label, row.why]
              .filter(Boolean)
              .join(" · "),
          })),
        }));
  read.catch(() => {
    if (lists.get(key)?.read === read) lists.delete(key);
  });
  lists.set(key, { at: Date.now(), read });
  return read;
}

function TileSheet({
  open,
  title,
  href,
  onClose,
  onLead,
}: {
  open: boolean;
  title: string;
  href: string | null;
  onClose: () => void;
  onLead: Opener["lead"];
}) {
  // What came back, for which list; set only when a read lands.
  const calm = useDesktopUi();
  const [got, setGot] = useState<{
    href: string;
    list: List | null;
    failed: boolean;
  } | null>(null);
  useEffect(() => {
    if (!open || !href) return;
    let live = true;
    readTileList(href, calm)
      .then((list) => live && setGot({ href, list, failed: false }))
      .catch(() => live && setGot({ href, list: null, failed: true }));
    return () => {
      live = false;
    };
  }, [open, href, calm]);
  const mine = got && got.href === href ? got : null;
  const rows = mine?.list?.rows ?? null;
  const total = mine?.list?.total ?? null;
  const failed = mine?.failed ?? false;
  const shown = rows?.slice(0, 12) ?? null;
  return (
    <Sheet
      data-sx-feature="home_lead_nothing_here_right_now_sheet"
      open={open}
      onClose={onClose}
      title={title}
      description={
        total === null
          ? undefined
          : `${total} ${total === 1 ? "lead" : "leads"}`
      }
      wide="right"
    >
      {failed ? (
        <p className={styles.note}>
          This list didn&apos;t load. Close it and try again.
        </p>
      ) : shown === null ? (
        <ul className={styles.rows} aria-busy="true">
          {[0, 1, 2, 3].map((n) => (
            <li key={n} className={styles.wait} />
          ))}
        </ul>
      ) : shown.length === 0 ? (
        <p className={styles.note}>Nothing here right now.</p>
      ) : (
        <ul className={styles.rows}>
          {shown.map((row, n) => (
            <li
              key={row.id}
              style={{ animationDelay: `${Math.min(n, 5) * 12}ms` }}
            >
              <button
                data-sx-feature="home_lead_activate"
                type="button"
                className={styles.row}
                disabled={!row.leadId}
                onClick={() => row.leadId && onLead(row.leadId)}
              >
                <span className={styles.face} aria-hidden="true">
                  {row.name.slice(0, 1)}
                </span>
                <span className={styles.words}>
                  <b>{row.name}</b>
                  <small>{row.line}</small>
                </span>
              </button>
              {row.leadId ? (
                <button
                  data-sx-feature="home_lead_call"
                  type="button"
                  className={styles.call}
                  aria-label={`Call ${row.name}`}
                  onClick={() => row.leadId && onLead(row.leadId, "call", row)}
                >
                  <Phone size={18} aria-hidden="true" />
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {href ? (
        <Link
          data-sx-feature="home_lead_see_all_in_leads"
          className={styles.all}
          href={href}
          onClick={onClose}
        >
          See all in Leads
          <ChevronRight size={16} aria-hidden="true" />
        </Link>
      ) : null}
    </Sheet>
  );
}
