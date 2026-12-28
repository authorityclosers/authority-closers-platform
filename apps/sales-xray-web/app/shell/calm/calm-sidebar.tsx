"use client";

import dynamic from "next/dynamic";
import { useSearchParams } from "next/navigation";
import {
  Suspense,
  useEffect,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
} from "react";

import { identityOf } from "../../calls-cache";
import { readSides } from "../../leads/leads-client";
import {
  readDuplicates,
  sayWaiting,
  useWaitingPairs,
} from "../../settings/duplicates/duplicates-client";
import { useBrainOn } from "../../ask-dipak/brain-on";
import { useMapDoor } from "../../map/map-door";
import { useMarketOn } from "../../market/market-on";
import { useWorkspaceAccess } from "../../workspace-access";
import { OLDER_CHANGED } from "./older/older-client";
import { can } from "../../organisation/roles";
import { callIdFromPath } from "../../analysis-routes";
import { plainPath } from "../../plain-path";
import { useScreenHeld } from "../screen-transition";
import { ReviewRailLink } from "../../review/review-badge";
import {
  areaFor,
  calmAreas,
  calmPanel,
  homePages,
  type CalmAreaKey,
  type CalmViewer,
} from "./calm-areas";
import { CalmPanel } from "./calm-panel";
import { CalmRail, type CalmRailProps } from "./calm-rail";
import { HOVER_MEDIA, hoverCapable, hoverIntent } from "./rail-hover";
import { recentKind, recordRecent, saidIn, useRecents } from "./recents";
import styles from "./calm-shell.module.css";

const CallsBeside = dynamic(
  () => import("../../report-library/calls-beside").then((m) => m.CallsBeside),
  { ssr: false },
);

export type CalmSidebarProps = Omit<
  CalmRailProps,
  "areas" | "lit" | "onExpand"
> & {
  viewer: CalmViewer;
  /** The address shown (a tapped place's while it loads). */
  pathname: string | null;
  homeHref: string;
  uploadHref: string;
  /** Show or hide the side panel (the shell's "[" toggle). */
  toggle: () => void;
  /** The workspace switch (the panel's head until S1b). */
  head?: ReactNode;
  /** Gold reviewers' Review row reads (signed in, loaded). */
  reviewLive: boolean;
  onAddLead?: () => void;
};

/** The pointer can hover (a mouse or a pen): only then does the rail open
 *  panels on hover; a tap opens an area as before. */
function useCanHover() {
  const [can, setCan] = useState(false);
  useEffect(() => {
    const media = window.matchMedia(HOVER_MEDIA);
    const read = () => setCan(media.matches);
    read();
    media.addEventListener("change", read);
    return () => media.removeEventListener("change", read);
  }, []);
  return can;
}

/** Each page you open joins Home's Recent, named by its own heading (a
 *  lead's name, a call's title) once it has drawn; Home itself does not. */
function useRecordVisit(pathname: string | null, search: string) {
  useEffect(() => {
    if (!pathname || ["/", "/dashboard"].includes(plainPath(pathname))) return;
    const href = `${pathname}${search ? `?${search}` : ""}`;
    const timer = window.setTimeout(() => {
      const title = (
        saidIn(document.querySelector("main h1")) ??
        saidIn(
          document.querySelector('[data-calm-panel] [aria-current="page"]'),
        ) ??
        ""
      ).slice(0, 80);
      if (title) recordRecent(href, title, recentKind(pathname));
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [pathname, search]);
}

function Sidebar({
  search,
  viewer,
  pathname,
  homeHref,
  uploadHref,
  toggle,
  head,
  reviewLive,
  onAddLead,
  collapsed,
  ...rail
}: CalmSidebarProps & { search: string }) {
  const brain = useBrainOn();
  const map = useMapDoor();
  const market = useMarketOn();
  const options = { homeHref, uploadHref, brain, map, market };
  const areas = calmAreas(viewer, options);
  // An area this role has no place in (a seller on a Manage address) lights
  // nothing; the panel keeps Home's shortcuts.
  const areaAt = (path: string | null): CalmAreaKey | null => {
    const area = areaFor(path, search);
    return areas.some((item) => item.key === area) ? area : null;
  };
  const lit = areaAt(pathname);
  // The rail lights with the press; the panel's list changes with the click,
  // so a pressed row is still there for it: the list as the press found it,
  // which may already be ahead of the page on screen.
  const held = useScreenHeld();
  const [found, setFound] = useState(lit);
  if (!held && found !== lit) setFound(lit);
  const listed = held ? found : lit;
  // The rail's hover (rail-hover.ts, from Vitals): resting on an icon shows
  // that area's pages in the panel; leaving puts the lit area back.
  const canHover = useCanHover();
  const [peek, setPeek] = useState<CalmAreaKey | null>(null);
  const [intent] = useState(() =>
    hoverIntent<CalmAreaKey>({
      rank: () => 0,
      onChange: (open) => setPeek(open[0] ?? null),
    }),
  );
  useEffect(() => () => intent.dispose(), [intent]);
  // A page opened puts the lit area back; a press held long and given back
  // opened none, and its row is still under the pointer.
  const opened = `${pathname}?${search}`;
  const clearedAt = useRef(opened);
  useEffect(() => {
    if (held || clearedAt.current === opened) return;
    clearedAt.current = opened;
    intent.clear();
  }, [opened, intent, held]);
  const peeked = canHover && peek && peek !== listed ? peek : null;
  const shown = peeked ?? listed;
  const recents = useRecents();
  // A report keeps the list it came from beside it; resting on
  // another area in the rail still shows that area's pages.
  const call = callIdFromPath(pathname ?? "");
  useRecordVisit(pathname, search);
  const hover = (key: CalmAreaKey) => ({
    onPointerEnter: (event: PointerEvent<HTMLElement>) => {
      if (hoverCapable(event.pointerType, canHover)) intent.enter(key, "rail");
    },
    onPointerLeave: (event: PointerEvent<HTMLElement>) => {
      if (hoverCapable(event.pointerType, canHover)) intent.leave();
    },
  });
  const homeish = shown === "home" || shown === null;
  // Chats has no pages of its own: the column stood there empty beside the
  // list. The page takes that room; an icon you rest on still opens its card.
  const bare =
    listed !== null &&
    listed !== "home" &&
    calmPanel(listed, viewer, options).length === 0;
  const access = useWorkspaceAccess();
  const tenant = access?.context?.tenantId;
  const person = access?.context?.personId;
  const scope =
    viewer.kind === "organisation" && can(viewer.role, "team.view")
      ? "team"
      : "mine";
  const key =
    listed === "leads" && tenant && person
      ? `${tenant}:${person}:${scope}`
      : null;
  const [older, setOlder] = useState<{
    key: string;
    count: number | undefined;
  } | null>(null);
  useEffect(() => {
    if (!key) return;
    let current: AbortController | undefined;
    const read = () => {
      current?.abort();
      const next = new AbortController();
      current = next;
      void readSides(scope, next.signal, true).then(
        (value) => {
          if (!next.signal.aborted) setOlder({ key, count: value.older });
        },
        () => undefined,
      );
    };
    read();
    window.addEventListener(OLDER_CHANGED, read);
    return () => {
      current?.abort();
      window.removeEventListener(OLDER_CHANGED, read);
    };
  }, [key, scope]);
  // Manage: how many pairs of leads wait in Duplicates. The page says it anew
  // after each decision, and this row with it.
  const me = identityOf(access?.context);
  const checks =
    listed === "manage" &&
    viewer.kind === "organisation" &&
    can(viewer.role, "leads.manage")
      ? me
      : null;
  useEffect(() => {
    if (!checks) return;
    const controller = new AbortController();
    readDuplicates(controller.signal).then(
      ({ total }) => {
        if (!controller.signal.aborted) sayWaiting(checks, total);
      },
      () => undefined,
    );
    return () => controller.abort();
  }, [checks]);
  const duplicates = useWaitingPairs(checks);
  return (
    <>
      <CalmRail
        {...rail}
        areas={areas}
        lit={lit}
        collapsed={collapsed}
        onExpand={() => {
          if (collapsed) toggle();
        }}
        onToggle={toggle}
        hover={hover}
        peek={peeked}
      />
      <CalmPanel
        // A new one, so the page beside it does not slide as it comes or goes.
        key={bare ? "bare" : "pages"}
        sections={
          homeish
            ? homePages(viewer, options)
            : calmPanel(shown, viewer, options)
        }
        recents={homeish ? recents : null}
        list={
          call && shown === "calls"
            ? (pages) => <CallsBeside id={call} pages={pages} />
            : null
        }
        peek={peeked}
        onPointerEnter={(event) => {
          if (peeked && hoverCapable(event.pointerType, canHover))
            intent.stay();
        }}
        onPointerLeave={(event) => {
          if (peeked && hoverCapable(event.pointerType, canHover))
            intent.leave();
        }}
        pathname={pathname}
        search={search}
        collapsed={collapsed || bare}
        head={head}
        extra={
          <ReviewRailLink
            live={reviewLive}
            className={styles.row}
            activeClassName=""
            iconClassName={styles.rowIcon}
            nameStyle={{}}
          />
        }
        // No Setup guide row until the guide has its own page: "/settings"
        // was a dead click from Leads (owner, 11 Dec: "clicks go waste").
        setupHref={null}
        onAddLead={onAddLead}
        older={older?.key === key ? older.count : undefined}
        duplicates={duplicates}
      />
    </>
  );
}

function LiveSidebar(props: CalmSidebarProps) {
  const search = useSearchParams()?.toString() ?? "";
  return <Sidebar {...props} search={search} />;
}

/**
 * The calm desktop's sidebar: the rail and the lit area's panel, inside the
 * shell's <aside> (BUILD-PLAN S1a). The query is read under Suspense, as
 * useSearchParams asks; until then the path alone decides.
 */
export function CalmSidebar(props: CalmSidebarProps) {
  return (
    <Suspense fallback={<Sidebar {...props} search="" />}>
      <LiveSidebar {...props} />
    </Suspense>
  );
}
