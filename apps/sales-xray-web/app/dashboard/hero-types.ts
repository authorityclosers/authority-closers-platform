/**
 * What the pictures on top of the team's Home share (hero-deck.tsx): what each
 * is told, what it may ask for, and how its 3D scene stands on the one stage.
 * No picture reads or counts anything itself: every figure here is the figure
 * the panels below it show (hero-data.ts).
 */
import type { ComponentType, ReactNode } from "react";
import type { Color, PerspectiveCamera, Scene, WebGLRenderer } from "three";

import type { LeadRow } from "../leads/leads-client";
import type { HomeNow } from "./hero-now";
import type { OwnCalls } from "./hero-own-math";
import type { FloorSide } from "./home-side";
import type { Money } from "./money-math";

export type HeroKey = "month" | "closest" | "late" | "week" | "fresh" | "path";

/** The month against its target (revenue-client.ts, team). Whole rupees. */
export type HeroMonth = {
  /** "2026-12". */
  month: string;
  /** Days in the month, 28 to 31, and today's number in it, in India. */
  days: number;
  today: number;
  /** Days left, today counted, as the month's bar has always said it. */
  left: number;
  /** Null: no target yet. */
  target: number | null;
  /** May set the target. */
  sets: boolean;
  won: number;
  sales: number;
  /** Won so far at the end of each day, day 1 first, up to today; null where
   *  the server does not say it (the steps then rise evenly to `won`). */
  daily: readonly number[] | null;
  /** Won leads without an amount. */
  unset: number;
  /** Sales still needed, at the company's own rates; null: not known. */
  salesToGo: number | null;
};

/** The follow-ups that are past their time: the list "Overdue" opens. */
export type HeroLate = {
  count: number;
  /** What they are worth in the same estimate as the money panel; null while
   *  nobody has said what a sale is worth. */
  worth: number | null;
  /** The worst first, as To Call has them. The first few, not all. */
  leads: readonly LeadRow[];
  /** Who holds how many, most first. `id` null: nobody's. */
  sellers: readonly { id: string | null; name: string; count: number }[];
  /** The list. */
  href: string;
};

export type HeroData = {
  /** When this was read (ms). */
  now: number;
  side: FloorSide;
  month: HeroMonth | null;
  /** Both halves of the money panel, the same sum. */
  money: Money | null;
  /** What the workspace says of its sales was read. */
  moneyKnown: boolean;
  /** New, Interested and Follow-up leads, test leads out, as the server sends
   *  them. hero-closest-rule.ts and hero-fresh.tsx choose from them. */
  near: readonly LeadRow[];
  late: HeroLate | null;
  /** Today's calls, tried and picked up; null: not read. */
  calls: { tried: number; connected: number } | null;
  /** All the leads nobody has called yet, however many of them are in `near`. */
  waiting: number;
  /** What the company has at all; null: not read (an older server). */
  company: HomeNow | null;
  /** One's own calls, where there is no company (personal-home.tsx). */
  own?: OwnCalls | null;
};

/** What a picture's buttons ask for. The deck does it and counts it. */
export type HeroAct =
  | { kind: "call"; lead: LeadRow }
  | { kind: "whatsapp"; lead: LeadRow }
  | { kind: "lead"; lead: LeadRow }
  /** The lead has no number: it opens with the box for one. */
  | { kind: "number"; lead: LeadRow }
  | { kind: "go"; href: string }
  | { kind: "money"; half: "slipping" | "coming" }
  | { kind: "takes" }
  | { kind: "target" };

export type HeroPictureProps = {
  data: HeroData;
  /** It is the one in front. The others stay readable but do nothing. */
  active: boolean;
  onAct: (act: HeroAct) => void;
  /**
   * Where the 3D is drawn. Put it once inside a `position: relative` box of a
   * fixed size, over the flat drawing: it fills the box, takes no taps, and is
   * empty until the 3D stands.
   */
  stage: ReactNode;
  /** The 3D stands in the box: the flat drawing may fade out under it. */
  live: boolean;
  /** Tells the running scene something new (which person is in front). Does
   *  nothing while there is none; the last one told is given to the next. */
  tell: (word: number) => void;
};

/** A picture of the deck. */
export type HeroPicture = {
  key: HeroKey;
  /** Its name in Arrange Home and for a screen reader: "The month". */
  title: string;
  /** False: it has nothing to say today, and is not in the deck at all. */
  has: (data: HeroData) => boolean;
  Picture: ComponentType<HeroPictureProps>;
  /** The scene's own file, fetched after the page stands. */
  scene: () => Promise<{ build: HeroBuild }>;
};

/** The one stage as a scene sees it. Sizes are CSS pixels. */
export type HeroStage = {
  width: number;
  height: number;
  /** The computer's wide deck; else a phone's. */
  wide: boolean;
  renderer: WebGLRenderer;
  /** This picture's own, empty, with the studio's light on it. */
  scene: Scene;
  camera: PerspectiveCamera;
  /** A colour token as this theme has it: colour("--sx-tone-good"). */
  colour: (token: string) => Color;
  /** The page's own font family, for words on a texture. */
  font: string;
  /** Draws once more with the next frame. Ask after any change. */
  draw: () => void;
  /** Runs `step` from 0 to 1 over `ms`, then stands still. A new run ends the
   *  one before it. */
  run: (ms: number, step: (part: number) => void) => void;
};

export type HeroTheme = "dark" | "light";

/** A picture's scene. Build it standing still, in its last position. */
export type HeroScene = {
  /** The box has another size: set the camera again. */
  resize: (width: number, height: number) => void;
  /** Its short entrance (under 900 ms, through stage.run), once. */
  show: () => void;
  /** Everything in its last position, without moving. */
  still: () => void;
  /** Frees geometries, materials and textures it made. */
  dispose: () => void;
  /** What the picture tells it. */
  told?: (word: number) => void;
};

export type HeroBuild = (
  stage: HeroStage,
  data: HeroData,
  theme: HeroTheme,
) => HeroScene | Promise<HeroScene>;

type HeroDid = "call" | "whatsapp" | "open" | "turn" | "target";

/** What a button in a picture carries, so that acting on it is counted by the
 *  app's own counting of named controls: which picture, and what was done, in
 *  the words the counting knows. No name, no amount. Spread it on the button
 *  or link. */
export const heroAct = (key: HeroKey, what: HeroDid) => ({
  "data-sx-feature": `home_hero_${key}_act`,
  "data-sx-value":
    what === "open"
      ? "show"
      : what === "turn"
        ? "arrow"
        : what === "target"
          ? "setup"
          : what === "whatsapp"
            ? "whatsapp"
            : "call",
});
