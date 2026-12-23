"use client";

import type { ReactNode } from "react";

import { useHomeOutline, useDashboardTeam } from "./dashboard-body";
import type { HomeRole } from "./home-shape";
import css from "./desk-wait.module.css";

/**
 * Home on a computer until the app knows its layout, and on a Classic one
 * until its Home's own code is here (home-first.tsx): the page's cards, empty,
 * where they will stand. What the server sent was drawn for a phone, and lay
 * in pieces over the computer's page until the app had started (23 Dec 2026).
 *
 * Where nobody has said yet who is looking, every shape is in the page and the
 * stylesheet shows the one this computer had last (html[data-ui],
 * shell-store.ts; html[data-home-role], home-shape.ts).
 */
type Look = "calm" | "classic";

/** A card with its title's bar and `rows` more. */
const Card = ({ at, rows = 0 }: { at: string; rows?: number }) => (
  <span className={css.card} data-at={at}>
    {Array.from({ length: rows }, (_, row) => (
      <i key={row} />
    ))}
  </span>
);
/** `count` cards of one size, side by side. */
const Row = ({ at, count }: { at: string; count: number }) => (
  <span className={css.set} data-at={at}>
    {Array.from({ length: count }, (_, card) => (
      <Card key={card} at="one" rows={1} />
    ))}
  </span>
);
const Pill = ({ at }: { at: string }) => (
  <i className={css.pill} data-at={at} />
);

const SHAPES: Record<Look, Record<"manager" | "seller", ReactNode>> = {
  calm: {
    manager: (
      <>
        <div className={css.hello}>
          <i />
          <Pill at="day" />
        </div>
        <div className={css.switches}>
          <Pill at="scope" />
          <Pill at="side" />
        </div>
        <div className={css.floor}>
          <Card at="board" rows={4} />
          <Card at="money" rows={1} />
          <Card at="needs" rows={3} />
          <Card at="sellers" rows={4} />
        </div>
      </>
    ),
    seller: (
      <>
        <div className={css.hello}>
          <i />
        </div>
        <Card at="inbox" rows={4} />
        <Card at="queue" rows={3} />
      </>
    ),
  },
  classic: {
    manager: (
      <>
        <div className={css.hello}>
          <b />
          <i />
        </div>
        <div className={css.switches}>
          <Pill at="scope" />
          <Pill at="day" />
        </div>
        <div className={css.columns}>
          <div>
            <i className={css.title} />
            <Pill at="side" />
            <div className={css.today}>
              <Card at="ring" />
              <Card at="calls" rows={1} />
              <Card at="rate" rows={1} />
            </div>
            <Card at="team" />
            <Row at="figures" count={4} />
          </div>
          <div>
            <Card at="needs" rows={3} />
            <Row at="sides" count={2} />
          </div>
        </div>
      </>
    ),
    seller: (
      <>
        <div className={css.hello}>
          <b />
          <i />
        </div>
        <Pill at="side" />
        <div className={css.today}>
          <i className={css.title} />
          <Row at="counters" count={4} />
          <Card at="next" rows={2} />
        </div>
        <Card at="visits" rows={2} />
        <Card at="queue" rows={3} />
      </>
    ),
  },
};

export function DeskWait() {
  const team = useDashboardTeam();
  const live = useHomeOutline();
  // Known once the workspace list is in; else the stylesheet's guess.
  const known: HomeRole | null = team === null ? null : (live ?? "none");
  return (
    <div
      className={css.wait}
      role="status"
      aria-busy="true"
      aria-label="Loading your dashboard"
    >
      {(["calm", "classic"] as const).map((look) =>
        (["manager", "seller"] as const).map((role) =>
          known === null || known === role ? (
            <div
              key={`${look}-${role}`}
              className={css.shape}
              data-look={look}
              data-role={known ? undefined : role}
            >
              {SHAPES[look][role]}
            </div>
          ) : null,
        ),
      )}
      {known === null || known === "none" ? (
        <div
          key="none"
          className={css.shape}
          data-look="any"
          data-role={known ? undefined : "none"}
        >
          <div className={css.hello}>
            <i />
          </div>
          <Card at="solo" rows={1} />
          <Card at="queue" rows={3} />
        </div>
      ) : null}
    </div>
  );
}
