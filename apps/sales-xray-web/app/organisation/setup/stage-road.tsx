"use client";

/**
 * The road from a new lead to a customer: one green step for each stage, the
 * new leads at the foot and the sale on top, with the people who stand on each.
 * A tap opens a stage. A finger never moves one (production 151 and 133); a
 * mouse drags a step by its grip, and the arrow keys do the same.
 */
import { EyeOff, GripVertical } from "lucide-react";
import {
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from "react";

import type { Draft } from "../../leads/journey/journey-client";
import { StageGlyph } from "../../leads/journey/stage-glyph";
import { stageTone } from "../../leads/journey/stage-look";
import { beside, road, roadTo, stepped } from "./stage-editor-model";
import styles from "./stage-road.module.css";

export const inWords = (count: number) => count.toLocaleString("en-IN");
export const peopleWords = (count: number) =>
  `${inWords(count)} ${count === 1 ? "person" : "people"}`;

/** At most this many stand on a step; the number beside them says the rest. */
const CROWD = 9;
// Where each stands: a little nearer or further, never in a straight row.
const NEARER = [1, 4, 0, 3, 5, 1, 4, 2, 5];

/** The people on a step. */
function People({ count }: { count: number }) {
  const shown = Math.min(count, CROWD);
  if (!shown) return null;
  const width = 18 + (shown - 1) * 13;
  return (
    <svg
      className={styles.people}
      width={width}
      height={34}
      viewBox={`0 0 ${width} 34`}
      aria-hidden="true"
    >
      {Array.from({ length: shown }, (_, index) => index)
        .sort((a, b) => NEARER[a] - NEARER[b])
        .map((index) => (
          <g
            key={index}
            transform={`translate(${index * 13 + 1} ${NEARER[index]})`}
          >
            <g style={{ "--one": index } as CSSProperties}>
              <ellipse cx="8" cy="25.6" rx="7" ry="2.2" data-shade="" />
              <path d="M2 24.4C2 16.6 4.4 12 8 12s6 4.6 6 12.4c0 2-12 2-12 0Z" />
              <circle cx="8" cy="6.4" r="4.7" />
            </g>
          </g>
        ))}
    </svg>
  );
}

type Drag = { id: string; from: number; to: number; dy: number; step: number };

export function StageRoad({
  list,
  picked,
  numbers,
  movable,
  onOpen,
  onMoved,
}: {
  list: Draft[];
  /** The stage that is open beside the road (a computer). */
  picked: string | null;
  /** The people at each stage: the whole company's, so not for a seller. */
  numbers: boolean;
  movable: boolean;
  onOpen: (stage: Draft) => void;
  onMoved: (next: Draft[]) => void;
}) {
  const steps = road(list);
  const off = beside(list);
  const [drag, setDrag] = useState<Drag | null>(null);
  const rows = useRef(new Map<string, HTMLLIElement>());
  const grabbed = useRef<{ y: number; tops: number[] } | null>(null);
  const top = Math.max(1, steps.length - 1);

  function grab(
    event: PointerEvent<HTMLButtonElement>,
    stage: Draft,
    from: number,
  ) {
    // A finger on the grip is someone scrolling, never a drag.
    if (event.pointerType !== "mouse" || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const tops = steps.map(
      (item) => rows.current.get(item.id)?.getBoundingClientRect().top ?? 0,
    );
    grabbed.current = { y: event.clientY, tops };
    setDrag({
      id: stage.id,
      from,
      to: from,
      dy: 0,
      step: Math.abs(tops[from] - (tops[from - 1] ?? tops[from])),
    });
  }

  function drift(event: PointerEvent<HTMLButtonElement>) {
    const start = grabbed.current;
    if (!drag || !start) return;
    const dy = event.clientY - start.y;
    const at = start.tops[drag.from] + dy;
    // Later stages stand higher on the page.
    const under = start.tops.filter(
      (value, index) => index !== drag.from && value > at,
    ).length;
    setDrag({ ...drag, dy, to: Math.max(1, under) });
  }

  function drop() {
    const done = drag;
    setDrag(null);
    grabbed.current = null;
    if (done && done.to !== done.from) onMoved(roadTo(list, done.id, done.to));
  }

  function nudge(event: KeyboardEvent<HTMLButtonElement>, stage: Draft) {
    const by = event.key === "ArrowUp" ? 1 : event.key === "ArrowDown" ? -1 : 0;
    if (!by) return;
    event.preventDefault();
    const next = stepped(list, stage, by);
    if (next !== list) onMoved(next);
  }

  /** How far a step makes room for the one that is dragged. */
  function room(index: number): number {
    if (!drag) return 0;
    if (index === drag.from) return drag.dy;
    if (index > drag.from && index <= drag.to) return drag.step;
    if (index < drag.from && index >= drag.to) return -drag.step;
    return 0;
  }

  const named = (stage: Draft) =>
    [
      stage.label,
      numbers ? peopleWords(stage.leads) : "",
      stage.visible === false ? "hidden from sellers" : "",
    ]
      .filter(Boolean)
      .join(", ");
  const glyph = (stage: Draft, size: number) => (
    <span className={styles.mark}>
      <StageGlyph
        kind={stage.kind}
        milestone={stage.milestone}
        color={stageTone(stage)}
        size={size}
      />
    </span>
  );

  return (
    <>
      <ol
        className={styles.road}
        reversed
        aria-label="Your lead stages"
        style={{ "--top": top } as CSSProperties}
      >
        {steps
          .map((stage, index) => {
            const y = room(index);
            return (
              <li
                key={stage.id}
                ref={(node) => {
                  if (node) rows.current.set(stage.id, node);
                  else rows.current.delete(stage.id);
                }}
                className={styles.step}
                data-foot={index === 0 ? "" : undefined}
                data-dragged={drag?.id === stage.id ? "" : undefined}
                data-dragging={drag ? "" : undefined}
                style={
                  {
                    "--up": index,
                    zIndex: steps.length - index,
                    transform: y ? `translateY(${y}px)` : undefined,
                  } as CSSProperties
                }
              >
                <button
                  data-sx-feature="org_stages_menu_open"
                  type="button"
                  className={styles.face}
                  aria-label={named(stage)}
                  aria-haspopup="dialog"
                  aria-current={picked === stage.id ? "true" : undefined}
                  onClick={() => onOpen(stage)}
                >
                  {numbers ? <People count={stage.leads} /> : null}
                  {glyph(stage, 30)}
                  <strong>
                    {stage.label}
                    {stage.visible === false ? (
                      <EyeOff aria-hidden="true" />
                    ) : null}
                  </strong>
                  {numbers ? (
                    <span
                      className={styles.number}
                      data-none={stage.leads ? undefined : ""}
                    >
                      {inWords(stage.leads)}
                    </span>
                  ) : null}
                </button>
                {movable && index > 0 ? (
                  <button
                    data-sx-feature="org_setup_stage_editor_grip"
                    type="button"
                    className={styles.grip}
                    aria-label={`Move ${stage.label}`}
                    aria-describedby="stage-move-help"
                    onPointerDown={(event) => grab(event, stage, index)}
                    onPointerMove={drift}
                    onPointerUp={drop}
                    onPointerCancel={() => {
                      setDrag(null);
                      grabbed.current = null;
                    }}
                    onKeyDown={(event) => nudge(event, stage)}
                  >
                    <GripVertical aria-hidden="true" />
                  </button>
                ) : null}
              </li>
            );
          })
          .reverse()}
      </ol>
      {movable ? (
        <p className={styles.unseen} id="stage-move-help">
          Drag to move, or use the up and down arrow keys.
        </p>
      ) : null}
      {off.length ? (
        <ul className={styles.off} aria-label="Off the road">
          {off.map((stage) => (
            <li key={stage.id}>
              <button
                data-sx-feature="org_stages_menu_open"
                type="button"
                aria-label={named(stage)}
                aria-haspopup="dialog"
                aria-current={picked === stage.id ? "true" : undefined}
                onClick={() => onOpen(stage)}
              >
                <span>
                  {glyph(stage, 30)}
                  {numbers ? (
                    <b data-none={stage.leads ? undefined : ""}>
                      {inWords(stage.leads)}
                    </b>
                  ) : null}
                </span>
                <strong>
                  {stage.label}
                  {stage.visible === false ? (
                    <EyeOff aria-hidden="true" />
                  ) : null}
                </strong>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}
