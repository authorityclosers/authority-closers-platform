"use client";

/**
 * Arrange Home: which picture is first, in what order they and the panels under
 * them stand, and which are not shown (owner, 25 Dec 2026). Smart lets Home
 * choose the first picture (hero-order.ts). Kept on this device for this
 * person in this company; every change shows at once, and one tap goes back.
 */
import { ArrowDown, ArrowUp, Eye, EyeOff, RotateCcw } from "lucide-react";
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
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
  readArrangement,
  type Arrangement,
  type PanelKey,
  type Whose,
} from "./hero-order";
import type { HeroKey } from "./hero-types";

const NAME: Record<HeroKey | PanelKey, string> = {
  month: "The month",
  closest: "Closest to buying",
  late: "Call these first",
  todo: "Do now",
  team: "Team today",
  ask: "Questions for you",
  mine: "My tasks",
};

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
  onMove,
  onHide,
}: {
  title: string;
  list: readonly T[];
  hidden: Arrangement["hidden"];
  onMove: (key: T, by: -1 | 1) => void;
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
          return (
            <li key={key} data-off={off ? "" : undefined}>
              <span>{NAME[key]}</span>
              <button
                type="button"
                data-sx-feature="home_arrange_move"
                data-sx-value="previous"
                data-move={`${key}-1`}
                aria-label={`Move ${NAME[key]} up`}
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
                aria-label={`Move ${NAME[key]} down`}
                aria-disabled={index === list.length - 1}
                onClick={() => move(1)}
              >
                <ArrowDown size={20} strokeWidth={2.2} aria-hidden="true" />
              </button>
              {/* Everything else of the team's Home is behind this one. */}
              {key === "team" ? (
                <i aria-hidden="true" />
              ) : (
                <button
                  type="button"
                  data-sx-feature="home_arrange_show"
                  data-sx-value={off ? "on" : "off"}
                  aria-label={`Show ${NAME[key]}`}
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
}: {
  open: boolean;
  onClose: () => void;
}) {
  const [now, keep] = useArrangement();
  const change = (next: Partial<Arrangement>) => keep({ ...now, ...next });
  const hide = (key: HeroKey | PanelKey) =>
    change({
      hidden: now.hidden.includes(key)
        ? now.hidden.filter((one) => one !== key)
        : [...now.hidden, key],
    });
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
              onClick={() => change({ mode })}
            >
              {word}
            </button>
          ))}
        </div>
        <p className={styles.says}>
          {now.mode === "smart"
            ? "Home opens on what matters most now."
            : "Home opens on the first one you show."}
        </p>
        <Rows
          title="On top"
          list={now.pictures}
          hidden={now.hidden}
          // An order of one's own is what "My order" is.
          onMove={(key, by) =>
            change({ mode: "mine", pictures: moved(now.pictures, key, by) })
          }
          onHide={hide}
        />
        <Rows
          title="Below"
          list={now.panels}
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
