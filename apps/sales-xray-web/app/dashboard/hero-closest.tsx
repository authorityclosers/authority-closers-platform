"use client";

/**
 * "6 more sales": the people nearest to buying on a wide arc that turns (owner,
 * 25 Dec 2026: "six closest people"). The front card says what they wait for;
 * Call and WhatsApp are for that one. A finger or the mouse on the cards turns
 * the arc and it settles on a person; a tap on a card beside brings it to the
 * front, a tap on the front one opens the lead. The deck is swiped above and
 * below the cards. The cards are painted once for the page and once for the 3D
 * (hero-closest-card.ts), at the same places (hero-closest-arc.ts).
 */
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from "react";

import type { LeadRow } from "../leads/leads-client";
import { tick } from "../ui/haptics";
import { HeroCall, HeroWhatsApp } from "./hero-call";
import {
  arcLook,
  dragOf,
  frontAt,
  heldPos,
  placeOf,
  settleAt,
  spotOf,
  wayTo,
  type ArcLook,
} from "./hero-closest-arc";
import { cardInks, paintCard } from "./hero-closest-card";
import styles from "./hero-closest.module.css";
import {
  closestOf,
  firstName,
  personOf,
  type ClosePerson,
} from "./hero-closest-rule";
import {
  heroAct,
  type HeroData,
  type HeroKey,
  type HeroPicture,
  type HeroPictureProps,
} from "./hero-types";
import { figureOf } from "./money-math";
import { inr } from "./revenue-client";

const SETTLE_MS = 420;
/** A finger that went this far sideways turns the arc; less is a tap. */
const TURNS_PX = 7;

export type ClosestWords = { head: string; more: string | null };

/** Whose cards an arc has, and what it says over them. */
export type People = {
  key: HeroKey;
  title: string;
  /** For a screen reader: the arc's own name. */
  label: string;
  rows: (data: HeroData, most?: number) => readonly LeadRow[];
  person: (row: LeadRow, now: Date) => ClosePerson;
  words: (data: HeroData, people: number) => ClosestWords;
  scene: HeroPicture["scene"];
};

/** The month's own two figures, said as sales; without them, who is here. */
export function closestWords(data: HeroData, people: number): ClosestWords {
  const { month, money, company } = data;
  if (company?.leads === 1)
    return { head: "Your first lead", more: "Close to buying" };
  const short = month?.target ? month.target - month.won : 0;
  if (month && short > 0 && month.salesToGo)
    return {
      head: `${new Intl.NumberFormat("en-IN").format(month.salesToGo)} more ${month.salesToGo === 1 ? "sale" : "sales"}`,
      more: `${inr(short)} to go in ${month.left} ${month.left === 1 ? "day" : "days"}`,
    };
  return {
    head: people === 1 ? "One is close to buying" : `${people} close to buying`,
    more: money?.coming.leads
      ? `${money.coming.worth === null ? "" : "About "}${figureOf(money.coming)} can still come`
      : null,
  };
}

const still = () =>
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

/** The card read out: who, what they wait for, since when, with whom. */
const spoken = (person: ClosePerson) =>
  [
    person.name,
    person.about,
    person.waits,
    person.when,
    person.seller ? `with ${person.seller.name}` : "",
  ]
    .filter(Boolean)
    .join(", ");

function PeopleArc({
  of,
  data,
  active,
  onAct,
  stage,
  live,
  tell,
}: HeroPictureProps & { of: People }) {
  const rows = useMemo(() => of.rows(data), [of, data]);
  const people = useMemo(
    () => rows.map((row) => of.person(row, new Date(data.now))),
    [of, rows, data.now],
  );
  const count = people.length;
  const [front, setFront] = useState(0);
  const arc = useRef<HTMLDivElement>(null);
  const cards = useRef<(HTMLButtonElement | null)[]>([]);
  const look = useRef<ArcLook | null>(null);
  const pos = useRef(0);
  const frame = useRef(0);
  const said = useRef(tell);
  const held = useRef<{
    id: number;
    x: number;
    y: number;
    from: number;
    at: number;
    speed: number;
    turning: boolean;
  } | null>(null);
  /** The tap that ends a drag opens nothing. */
  const dragged = useRef(false);

  /** Everything where `pos` has it, flat and 3D alike. */
  const place = () => {
    const now = look.current;
    if (!now) return;
    cards.current.forEach((card, index) => {
      if (!card || index >= count) return;
      const at = placeOf(index, pos.current, count, now.wide);
      const spot = spotOf(at, count, now);
      card.style.transform = `translate(-50%, -50%) translate3d(${spot.x.toFixed(2)}px, 0, ${spot.z.toFixed(2)}px) rotateY(${spot.ry.toFixed(4)}rad)`;
      card.style.opacity = spot.seen.toFixed(3);
      card.style.visibility = spot.seen > 0.02 ? "" : "hidden";
      card.style.zIndex = String(20 - Math.round(Math.abs(at) * 2));
      card.style.setProperty("--lit", spot.lit.toFixed(3));
    });
    said.current(pos.current);
  };

  // The person in front stays there when the list is read again.
  const shown = useRef<string | null>(null);
  useLayoutEffect(() => {
    said.current = tell;
    const kept = people.findIndex(({ id }) => id === shown.current);
    if (!held.current && !frame.current) {
      const next = kept < 0 ? 0 : kept;
      if (frontAt(pos.current, count) !== next || kept < 0) pos.current = next;
      setFront(next);
      shown.current = people[next]?.id ?? null;
    }
    place();
    // `place` reads refs and `count`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [people, count, tell]);

  // The cards are painted at the size the picture has, in the page's colours.
  useEffect(() => {
    const box = arc.current;
    if (!box) return;
    let gone = false;
    const paint = () => {
      const { clientWidth: w, clientHeight: h } = box;
      if (gone || !w || !h) return;
      const wide = window.matchMedia?.("(min-width: 900px)").matches ?? false;
      const now = arcLook(w, h, wide);
      look.current = now;
      box.style.setProperty("--far", `${now.far}px`);
      box.style.setProperty("--eye", `${now.eye.x}px ${now.eye.y}px`);
      box.style.setProperty("--card-w", `${now.card.w}px`);
      box.style.setProperty("--card-h", `${now.card.h}px`);
      box.style.setProperty("--front-x", `${now.front.x}px`);
      box.style.setProperty("--front-y", `${now.front.y}px`);
      const theme =
        document.documentElement.dataset.theme === "dark" ? "dark" : "light";
      const inks = cardInks(box);
      people.forEach((person, index) => {
        cards.current[index]
          ?.querySelectorAll("canvas")
          .forEach((canvas, face) =>
            paintCard(
              person,
              now.card,
              { lit: face === 1, rim: true, theme, inks },
              canvas,
            ),
          );
      });
      place();
      box.dataset.painted = "";
    };
    paint();
    const sized = new ResizeObserver(() => paint());
    sized.observe(box);
    const themed = new MutationObserver(paint);
    themed.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    void document.fonts?.ready.then(paint);
    return () => {
      gone = true;
      sized.disconnect();
      themed.disconnect();
    };
    // `place` reads refs; the people are what is painted.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [people]);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  const glide = (to: number) => {
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    const from = pos.current;
    // The buttons below are for the one who is coming, at once.
    const next = frontAt(to, count);
    if (people[next]?.id !== shown.current) tick();
    shown.current = people[next]?.id ?? null;
    setFront(next);
    if (still() || Math.abs(to - from) < 0.002) {
      pos.current = to;
      place();
      return;
    }
    let start = 0;
    const step = (at: number) => {
      if (!start) start = at;
      const part = Math.min(1, (at - start) / SETTLE_MS);
      pos.current = from + (to - from) * (1 - Math.pow(1 - part, 3));
      frame.current = part < 1 ? requestAnimationFrame(step) : 0;
      place();
    };
    frame.current = requestAnimationFrame(step);
  };

  const turns = active && count > 1;
  const onDown = (event: PointerEvent<HTMLDivElement>) => {
    dragged.current = false;
    if (!turns || event.button > 0 || !event.isPrimary) return;
    // The deck's own swipe begins outside the cards.
    event.stopPropagation();
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    held.current = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      from: pos.current,
      at: event.timeStamp,
      speed: 0,
      turning: false,
    };
  };
  const onMove = (event: PointerEvent<HTMLDivElement>) => {
    const hold = held.current;
    if (!hold || hold.id !== event.pointerId || !look.current) return;
    const by = event.clientX - hold.x;
    if (!hold.turning) {
      if (Math.abs(by) < TURNS_PX) return;
      hold.turning = true;
      hold.x += Math.sign(by) * TURNS_PX;
      dragged.current = true;
      // Not every browser lets a made-up pointer be held.
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // The moves still come while the finger is over the cards.
      }
    }
    event.stopPropagation();
    const far = dragOf(look.current);
    const want = hold.from - (event.clientX - hold.x) / far;
    const kept = heldPos(want, count);
    const next = kept + (want - kept) * 0.25;
    const past = Math.max(1, event.timeStamp - hold.at);
    hold.speed =
      hold.speed * 0.4 + (((next - pos.current) * 1000) / past) * 0.6;
    hold.at = event.timeStamp;
    pos.current = next;
    place();
  };
  const onUp = (event: PointerEvent<HTMLDivElement>) => {
    const hold = held.current;
    if (!hold || hold.id !== event.pointerId) return;
    held.current = null;
    if (hold.turning) {
      event.stopPropagation();
      // Only this drag's own click is dropped, not a later press by keyboard.
      window.setTimeout(() => {
        dragged.current = false;
      }, 60);
    }
    // A finger that rested before it left throws nothing.
    const speed = event.timeStamp - hold.at > 90 ? 0 : hold.speed;
    if (hold.turning) glide(settleAt(pos.current, speed, count));
    else if (pos.current !== Math.round(pos.current))
      glide(settleAt(pos.current, 0, count));
  };
  const onClickCapture = (event: MouseEvent) => {
    if (!dragged.current) return;
    dragged.current = false;
    event.preventDefault();
    event.stopPropagation();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const by =
      event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!by || !turns || event.altKey || event.metaKey || event.ctrlKey) return;
    event.preventDefault();
    event.stopPropagation();
    const to = heldPos(Math.round(pos.current) + by, count);
    glide(to);
    cards.current[frontAt(to, count)]?.focus({ preventScroll: true });
  };

  const person = people[Math.min(front, count - 1)];
  if (!person) return null;
  const lead: LeadRow = rows[Math.min(front, count - 1)];
  const words = of.words(data, count);
  const name = firstName(person.name);
  return (
    <div className={styles.closest} data-live={live ? "" : undefined}>
      <header className={styles.head}>
        <h2>{words.head}</h2>
        {words.more ? <p>{words.more}</p> : null}
      </header>
      <div
        ref={arc}
        className={styles.arc}
        role="group"
        aria-label={of.label}
        data-hero-own={turns ? "" : undefined}
        data-turns={turns ? "" : undefined}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onClickCapture={onClickCapture}
        onKeyDown={onKeyDown}
      >
        <div className={styles.ring}>
          {people.map((one, index) => (
            <button
              key={one.id}
              ref={(card) => {
                cards.current[index] = card;
              }}
              type="button"
              className={styles.card}
              tabIndex={active && index === front ? 0 : -1}
              aria-label={spoken(one)}
              aria-current={index === front ? "true" : undefined}
              {...heroAct(of.key, index === front ? "open" : "turn")}
              onClick={() => {
                if (!active) return;
                if (index === front) onAct({ kind: "lead", lead: rows[index] });
                else glide(wayTo(index, pos.current, count));
              }}
            >
              <canvas aria-hidden="true" />
              <canvas aria-hidden="true" data-lit="" />
            </button>
          ))}
        </div>
        {stage}
      </div>
      <div className={styles.act}>
        {person.reach ? (
          <>
            <HeroCall
              {...heroAct(of.key, "call")}
              tabIndex={active ? undefined : -1}
              aria-label={`Call ${person.name}`}
              onClick={() => onAct({ kind: "call", lead })}
            >
              {name ? `Call ${name}` : "Call"}
            </HeroCall>
            <HeroWhatsApp
              {...heroAct(of.key, "whatsapp")}
              tabIndex={active ? undefined : -1}
              aria-label={`WhatsApp ${person.name}`}
              title="WhatsApp"
              onClick={() => onAct({ kind: "whatsapp", lead })}
            />
          </>
        ) : (
          <HeroCall
            {...heroAct(of.key, "open")}
            phone={false}
            tabIndex={active ? undefined : -1}
            aria-label={`Add a phone number for ${person.name}`}
            onClick={() => onAct({ kind: "number", lead })}
          >
            Add phone number
          </HeroCall>
        )}
      </div>
    </div>
  );
}

export const peoplePicture = (of: People): HeroPicture => ({
  key: of.key,
  title: of.title,
  has: (data) => of.rows(data, 1).length > 0,
  Picture: (props) => <PeopleArc of={of} {...props} />,
  scene: of.scene,
});

export const closestPicture = peoplePicture({
  key: "closest",
  title: "Closest to buying",
  label: "People close to buying",
  rows: (data, most) => closestOf(data.near, new Date(data.now), most),
  person: personOf,
  words: closestWords,
  scene: () => import("./hero-closest-scene"),
});

export default closestPicture;
