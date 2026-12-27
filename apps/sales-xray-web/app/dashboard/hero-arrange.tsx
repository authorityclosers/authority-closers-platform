"use client";

/**
 * Arrange Home: which picture is first, in what order they and the panels under
 * them stand, and which are not shown (owner, 25 Dec 2026). Smart lets Home
 * choose the pictures (hero-rule.ts); a pin keeps one of them first. Kept on this device for this
 * person in this company; every change shows at once, and one tap goes back.
 */
import { ArrowDown, ArrowUp, Eye, EyeOff, Pin, RotateCcw } from "lucide-react";
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { Sheet } from "../ui/sheet";
import { useWorkspaceAccess } from "../workspace-access";
import styles from "./hero-arrange.module.css";
import {
  ARRANGED,
  AS_IT_WAS,
  keepArrangement,
  keptArrangement,
  moved,
  PICTURES,
  readArrangement,
  type Arrangement,
  type PanelKey,
  type Whose,
} from "./hero-order";
import type { HomeNow } from "./hero-now";
import type { HeroKey } from "./hero-types";

const NAME: Record<HeroKey | PanelKey, string> = {
  month: "The month",
  closest: "Closest to buying",
  late: "Call these first",
  week: "This week",
  fresh: "New people",
  path: "First steps",
  todo: "Do now",
  team: "Team today",
  ask: "Questions for you",
  mine: "My tasks",
};

/** As the page itself calls it for one person. */
const ALONE = { ...NAME, team: "Today" };

/** Why a picture is not on Home: there is nothing in it now. */
const EMPTY: Record<HeroKey, string> = {
  month: "After a sale this month",
  closest: "When someone is interested",
  late: "No follow-up is late",
  week: "No call in 7 days",
  fresh: "Nobody waits for a first call",
  path: "All five are done",
};
function emptyWord(key: HeroKey, company: HomeNow | null): string {
  if (key === "week" || key === "path") {
    if (!company) return "Not loaded now";
    if (key === "week" && !company.week.length)
      return "Too many calls for one picture";
  }
  return EMPTY[key];
}

const onArranged = (change: () => void) => {
  window.addEventListener(ARRANGED, change);
  window.addEventListener("storage", change);
  return () => {
    window.removeEventListener(ARRANGED, change);
    window.removeEventListener("storage", change);
  };
};

export function useWhose(): Whose {
  const context = useWorkspaceAccess()?.context;
  const personId = context?.personId;
  const tenantId = context?.tenantId;
  return useMemo(
    () => (personId && tenantId ? { personId, tenantId } : null),
    [personId, tenantId],
  );
}

export function useArrangement(): [
  Arrangement,
  (next: Arrangement | null) => void,
] {
  const who = useWhose();
  const raw = useSyncExternalStore(
    onArranged,
    () => keptArrangement(who),
    () => null,
  );
  const arrangement = useMemo(() => readArrangement(raw), [raw]);
  const keep = useCallback(
    (next: Arrangement | null) => keepArrangement(who, next),
    [who],
  );
  return [arrangement, keep];
}

function Rows<T extends HeroKey | PanelKey>({
  title,
  list,
  hidden,
  pin,
  names = NAME,
  note,
  onMove,
  onPin,
  onHide,
}: {
  title: string;
  list: readonly T[];
  hidden: Arrangement["hidden"];
  pin?: HeroKey | null;
  names?: Record<HeroKey | PanelKey, string>;
  /** Said under a name: why it is not on Home now. */
  note?: (key: T) => string | null;
  onMove: (key: T, by: -1 | 1) => void;
  /** With it a row is pinned, not moved. */
  onPin?: (key: T) => void;
  onHide: (key: T) => void;
}) {
  const box = useRef<HTMLUListElement>(null);
  /** The button that moved its row keeps the keyboard. */
  const last = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!last.current) return;
    box.current
      ?.querySelector<HTMLElement>(`[data-move="${last.current}"]`)
      ?.focus({ preventScroll: true });
    last.current = null;
  }, [list]);
  return (
    <section className={styles.group}>
      <h3>{title}</h3>
      <ul ref={box}>
        {list.map((key, index) => {
          const off = hidden.includes(key) && key !== "team";
          const move = (by: -1 | 1) => {
            const to = index + by;
            if (to < 0 || to >= list.length) return;
            last.current = `${key}${by}`;
            onMove(key, by);
          };
          const says = off ? null : note?.(key);
          const pinned = pin === key;
          return (
            <li
              key={key}
              data-off={off ? "" : undefined}
              data-pins={onPin ? "" : undefined}
            >
              <span>
                {names[key]}
                {says ? <small>{says}</small> : null}
              </span>
              {onPin ? (
                <button
                  type="button"
                  data-sx-feature="home_arrange_pin"
                  data-sx-value={pinned ? "off" : "first"}
                  aria-label={`Keep ${names[key]} first`}
                  aria-pressed={pinned}
                  onClick={() => onPin(key)}
                >
                  <Pin
                    size={20}
                    strokeWidth={2.2}
                    fill={pinned ? "currentColor" : "none"}
                    aria-hidden="true"
                  />
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    data-sx-feature="home_arrange_move"
                    data-sx-value="previous"
                    data-move={`${key}-1`}
                    aria-label={`Move ${names[key]} up`}
                    aria-disabled={index === 0}
                    onClick={() => move(-1)}
                  >
                    <ArrowUp size={20} strokeWidth={2.2} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    data-sx-feature="home_arrange_move"
                    data-sx-value="next"
                    data-move={`${key}1`}
                    aria-label={`Move ${names[key]} down`}
                    aria-disabled={index === list.length - 1}
                    onClick={() => move(1)}
                  >
                    <ArrowDown size={20} strokeWidth={2.2} aria-hidden="true" />
                  </button>
                </>
              )}
              {/* Everything else of the team's Home is behind this one. */}
              {key === "team" ? (
                <i aria-hidden="true" />
              ) : (
                <button
                  type="button"
                  data-sx-feature="home_arrange_show"
                  data-sx-value={off ? "on" : "off"}
                  aria-label={`Show ${names[key]}`}
                  aria-pressed={!off}
                  onClick={() => onHide(key)}
                >
                  {off ? (
                    <EyeOff size={20} strokeWidth={2} aria-hidden="true" />
                  ) : (
                    <Eye size={20} strokeWidth={2} aria-hidden="true" />
                  )}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function ArrangeHome({
  open,
  onClose,
  can,
  shown,
  company,
  alone = false,
}: {
  open: boolean;
  onClose: () => void;
  /** The pictures that have something to show, and those on Home now. */
  can: readonly HeroKey[];
  shown: readonly HeroKey[];
  /** What the company has; null: not read. */
  company: HomeNow | null;
  /** One person alone has a day, no team. */
  alone?: boolean;
}) {
  const [now, keep] = useArrangement();
  const change = (next: Partial<Arrangement>) => keep({ ...now, ...next });
  const hide = (key: HeroKey | PanelKey) =>
    change({
      hidden: now.hidden.includes(key)
        ? now.hidden.filter((one) => one !== key)
        : [...now.hidden, key],
      pin: now.pin === key ? null : now.pin,
    });
  const smart = now.mode === "smart";
  // Smart: as they stand on Home now, then the rest. The list stays as it is
  // while the sheet is open, so nothing moves from under a finger.
  const [standing, setStanding] = useState<readonly HeroKey[] | null>(null);
  if (open !== (standing !== null))
    setStanding(
      open
        ? [...shown, ...now.pictures.filter((key) => !shown.includes(key))]
        : null,
    );
  const list = smart ? (standing ?? now.pictures) : now.pictures;
  const same = JSON.stringify(now) === JSON.stringify(AS_IT_WAS);
  return (
    <Sheet
      data-sx-feature="home_arrange"
      open={open}
      onClose={onClose}
      title="Arrange Home"
    >
      <div className={styles.arrange}>
        <div className={styles.mode} role="group" aria-label="First picture">
          {(
            [
              ["smart", "Smart"],
              ["mine", "My order"],
            ] as const
          ).map(([mode, word]) => (
            <button
              key={mode}
              type="button"
              data-sx-feature="home_arrange_mode"
              data-sx-value={mode === "smart" ? "first" : "sort"}
              aria-pressed={now.mode === mode}
              onClick={() =>
                change(
                  // One's own first order begins with what Home shows now.
                  mode === "mine" && now.pictures.join() === PICTURES.join()
                    ? { mode, pictures: list }
                    : { mode },
                )
              }
            >
              {word}
            </button>
          ))}
        </div>
        <p className={styles.says}>
          {smart
            ? "Home picks what matters most now. Pin one to keep it first."
            : "Home opens on the first one you show."}
        </p>
        <Rows
          title="On top"
          list={list}
          hidden={now.hidden}
          pin={now.pin}
          note={(key) =>
            !can.includes(key)
              ? emptyWord(key, company)
              : smart && !shown.includes(key)
                ? "Not needed now"
                : null
          }
          onMove={(key, by) =>
            change({ pictures: moved(now.pictures, key, by) })
          }
          onPin={
            smart
              ? (key) =>
                  change({
                    pin: now.pin === key ? null : key,
                    // What is kept first is shown.
                    hidden: now.hidden.filter((one) => one !== key),
                  })
              : undefined
          }
          onHide={hide}
        />
        <Rows
          title="Below"
          list={now.panels}
          names={alone ? ALONE : NAME}
          hidden={now.hidden}
          onMove={(key, by) => change({ panels: moved(now.panels, key, by) })}
          onHide={hide}
        />
        <button
          type="button"
          className={styles.back}
          data-sx-feature="home_arrange_back"
          disabled={same}
          onClick={() => keep(null)}
        >
          <RotateCcw size={18} strokeWidth={2.2} aria-hidden="true" />
          Back to how it was
        </button>
      </div>
    </Sheet>
  );
}
