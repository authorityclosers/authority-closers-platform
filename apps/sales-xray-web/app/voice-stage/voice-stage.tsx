"use client";

/*
 * The call's own voice while it is chosen, sent and analysed (owner, 22 Dec
 * 2026: the wait for a report made anew). One picture from the chosen file to
 * the opened report: the voice, then who of the two speaks when, then the
 * call's moments, then the report's page, and at the end the light opens outward. It moves only as the server moves: the
 * steps and the share that has arrived come from outside, nothing here runs
 * ahead of them.
 */
import { useEffect, useRef } from "react";

import type { SpokenTurn } from "../early-words";
import type { WaveformEnvelope } from "../source-waveform";
import {
  voiceField,
  type VoiceField,
  type VoiceFrame,
  type VoicePalette,
} from "./voice-field";
import { GRAIN, voiceGrains, voiceLevels } from "./voice-shapes";
import { drawStill, type VoicePicture } from "./voice-still";
import styles from "./voice-stage.module.css";

export type VoicePhase =
  /** Chosen, not sent: the voice breathes. */
  | "picked"
  /** Being sent: lit as far as `arrived` says. */
  | "sending"
  /** The three steps, as the server reports them. */
  | "listening"
  /** Its words are in: the two voices part, each in its own row. */
  | "voices"
  | "finding"
  | "writing"
  /** The report is here: the light opens outward and is gone. */
  | "ready"
  /** Saved and waiting, paused or not analysed: the voice at rest. */
  | "rest";

export type VoiceStageProps = {
  /** The call's measured loudness; null until it is known. */
  envelope: WaveformEnvelope | null;
  phase: VoicePhase;
  /** 0-1: how much of the file has arrived, while it is sent. */
  arrived?: number;
  /** Who speaks when, once the call's words are in. */
  turns?: readonly SpokenTurn[] | null;
  /** The line on show below: where it was said (0-1) and by which voice. */
  said?: { at: number; voice: number } | null;
  /** Said to a screen reader in place of the picture. */
  label?: string;
};

type Values = {
  split: number;
  gather: number;
  page: number;
  open: number;
  lit: number;
  hear: number;
  rest: number;
  tall: number;
};

/** Where each number is going in a phase. */
export function voiceAim(phase: VoicePhase, arrived?: number): Values {
  const still = {
    split: 0,
    gather: 0,
    page: 0,
    open: 0,
    lit: 1,
    hear: 0,
    rest: 0,
    tall: 0.86,
  };
  if (phase === "sending")
    return arrived === undefined
      ? { ...still, hear: 0.7, tall: 0.92 }
      : { ...still, lit: Math.min(1, Math.max(0, arrived)), tall: 0.92 };
  if (phase === "listening") return { ...still, hear: 1, tall: 1 };
  if (phase === "voices") return { ...still, split: 1, hear: 1, tall: 1 };
  if (phase === "finding") return { ...still, gather: 1, tall: 1 };
  if (phase === "writing") return { ...still, gather: 1, page: 1, tall: 1 };
  if (phase === "ready")
    return { ...still, gather: 1, page: 1, open: 1, tall: 1 };
  if (phase === "rest") return { ...still, rest: 1, tall: 0.8 };
  return still;
}

/** One frame nearer: the pictures change at an even pace, the rest eases in. */
export function voiceStep(from: Values, to: Values, seconds: number): Values {
  const even = (a: number, b: number, whole: number) =>
    a < b
      ? Math.min(b, a + seconds / whole)
      : Math.max(b, a - (seconds / whole) * 1.6);
  const near = (a: number, b: number, pull: number) =>
    b + (a - b) * Math.exp(-seconds * pull);
  return {
    // The rows stay as they are while the grains leave them for the moments.
    split:
      to.gather && from.gather < 1
        ? from.split
        : even(from.split, to.split, 1.2),
    gather: even(from.gather, to.gather, 1.5),
    page: even(from.page, to.page, 1.5),
    open: to.open ? even(from.open, 1, 0.9) : 0,
    lit: near(from.lit, to.lit, 5),
    hear: near(from.hear, to.hear, 3.2),
    rest: near(from.rest, to.rest, 3),
    tall: near(from.tall, to.tall, 3.4),
  };
}

/** Close enough that another frame would look the same. */
const settled = (now: Values, to: Values) =>
  (Object.keys(to) as (keyof Values)[]).every(
    (key) => Math.abs(now[key] - to[key]) < 0.004,
  );

const TONES = [
  "var(--lx-home-emerald, var(--lx-teal))",
  "var(--lx-home-sky, var(--lx-info))",
  "var(--lx-home-violet, var(--lx-info))",
  "var(--lx-home-rose, var(--lx-warning))",
  "var(--lx-muted)",
];

/** The theme's own colours, as the browser resolves them on this element. */
function readPalette(probe: HTMLElement): VoicePalette {
  const tones = TONES.map((tone) => {
    probe.style.color = tone;
    const found = getComputedStyle(probe).color;
    const parts = (found.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
    const whole = found.startsWith("rgb") ? 255 : 1;
    return [
      (parts[0] ?? 0) / whole,
      (parts[1] ?? 0) / whole,
      (parts[2] ?? 0) / whole,
    ] as const;
  });
  probe.style.color = "";
  const ink = tones[4];
  return { tones, dark: ink[0] * 0.3 + ink[1] * 0.59 + ink[2] * 0.11 > 0.5 };
}

const pictureOf = (phase: VoicePhase): VoicePicture =>
  phase === "voices"
    ? "voices"
    : phase === "finding"
      ? "moments"
      : phase === "writing" || phase === "ready"
        ? "page"
        : "voice";

const stillWanted = () =>
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

/**
 * A phone with little memory or few cores gets the lighter film from the start:
 * fewer grains on a coarser sheet, and a haze that stands still. The pictures
 * and their pace are the same.
 */
export function lightDevice(
  device: { hardwareConcurrency?: number; deviceMemory?: number } = navigator,
): boolean {
  return (
    (device.hardwareConcurrency ?? 8) <= 4 || (device.deviceMemory ?? 8) <= 3
  );
}

/** What the last voice on this page looked like when it left: the next one
 *  (the chosen file's, then the sending one's) carries on from there. */
let before: { values: Values; at: number } | null = null;
const CARRY_MS = 1_200;

export function VoiceStage({
  envelope,
  phase,
  arrived,
  turns = null,
  said = null,
  label = "Your call",
}: VoiceStageProps) {
  const host = useRef<HTMLDivElement>(null);
  const aim = useRef({ phase, arrived, envelope, turns, said });
  /** Set by the drawing below: the phase, the share or the call changed. */
  const changed = useRef<((measured: boolean) => void) | null>(null);

  useEffect(() => {
    const measured =
      aim.current.envelope !== envelope || aim.current.turns !== turns;
    aim.current = { phase, arrived, envelope, turns, said };
    changed.current?.(measured);
  }, [phase, arrived, envelope, turns, said]);

  useEffect(() => {
    const box = host.current;
    if (!box || typeof window.ResizeObserver === "undefined") return;
    // Its own sheet each time: a kept tab runs this again on the same page.
    const sheet = box.appendChild(document.createElement("canvas"));
    sheet.dataset.sheet = "";
    /** Drawn on plainly, once, where the graphics chip cannot be used. */
    let paper: HTMLCanvasElement | null = null;
    const light = lightDevice();
    box.toggleAttribute("data-light", light);
    const ratio = Math.min(light ? 1.5 : 2, window.devicePixelRatio || 1);
    let field: VoiceField | null =
      typeof window.WebGLRenderingContext === "undefined"
        ? null
        : voiceField(sheet, ratio);
    if (!field && typeof window.CanvasRenderingContext2D === "undefined")
      return () => sheet.remove();
    let palette = readPalette(box);
    let width = 0;
    let height = 0;
    let grains = new Float32Array();
    /** The voice before the measurement, and how far it has become the call. */
    let turning: { from: Float32Array; to: Float32Array; at: number } | null =
      null;
    const carried =
      before && performance.now() - before.at < CARRY_MS ? before.values : null;
    let values: Values = carried
      ? { ...carried, open: 0 }
      : { ...voiceAim("picked"), tall: 0.04 };
    const finger: [number, number, number] = [0, 0, 0];
    let pressed = 0;
    let frame = 0;
    let last = 0;
    let shown = true;
    /** The place the light listens to; it glides from line to line. */
    const spot = { at: -1, row: 1 };
    let slow = 0;
    let share = 1;
    const calm = stillWanted();

    const measure = () => {
      const rect = box.getBoundingClientRect();
      width = Math.round(rect.width);
      height = Math.round(rect.height);
      if (!width || !height) return;
      const count = light ? 4_600 : width < 520 ? 7_600 : 12_000;
      grains = voiceGrains(
        voiceLevels(aim.current.envelope),
        width,
        height,
        count,
        aim.current.turns,
      );
      turning = null;
      field?.fill(grains, width, height);
    };

    const picture = (time: number): VoiceFrame => ({
      time,
      ...values,
      spot: spot.at,
      row: spot.row,
      touch: finger,
    });

    const still = () => {
      if (!width || !height) return;
      const now = voiceAim(aim.current.phase, aim.current.arrived);
      if (field) {
        values = { ...now, hear: 0, open: 0 };
        field.draw(picture(9.4), palette);
      } else {
        paper ??= box.appendChild(document.createElement("canvas"));
        drawStill(
          paper,
          grains,
          pictureOf(aim.current.phase),
          palette,
          width,
          height,
          ratio,
          aim.current.phase === "rest",
        );
      }
    };

    const run = (now: number) => {
      frame = 0;
      if (!field || !shown) return;
      const passed = last ? Math.min(0.25, (now - last) / 1_000) : 0.016;
      // A slower phone draws fewer grains rather than fewer frames.
      if (last && now - last > 30) slow += 1;
      else slow = Math.max(0, slow - 0.25);
      if (slow > 24 && share > 0.4) {
        share *= 0.7;
        slow = 0;
      }
      last = now;
      values = voiceStep(
        values,
        voiceAim(aim.current.phase, aim.current.arrived),
        passed,
      );
      const line = aim.current.phase === "voices" ? aim.current.said : null;
      if (!line) spot.at = -1;
      else {
        const row = line.voice === 0 ? -1 : 1;
        // Another voice, or the first line: the light is there at once.
        spot.at =
          spot.at < 0 || spot.row !== row
            ? line.at
            : line.at + (spot.at - line.at) * Math.exp(-passed * 5);
        spot.row = row;
      }
      finger[2] += (pressed - finger[2]) * (1 - Math.exp(-passed * 9));
      if (turning) {
        const t = Math.min(1, (now - turning.at) / 620);
        const eased = 1 - (1 - t) ** 3;
        const { from, to } = turning;
        for (let index = 0; index < grains.length; index += 1)
          grains[index] = from[index] + (to[index] - from[index]) * eased;
        field.fill(grains, width, height);
        if (t === 1) turning = null;
      }
      field.draw(picture(now / 1_000), palette, share);
      // A call that has stopped lies still: nothing is drawn again until
      // something changes or a finger comes, however long the screen is open.
      if (
        aim.current.phase === "rest" &&
        !turning &&
        !pressed &&
        finger[2] < 0.01 &&
        settled(values, voiceAim("rest"))
      )
        return;
      frame = requestAnimationFrame(run);
    };
    const go = () => {
      if (calm || !field) still();
      else if (!frame && shown) {
        last = 0;
        frame = requestAnimationFrame(run);
      }
    };

    changed.current = (measured) => {
      if (measured && width && height) {
        const to = voiceGrains(
          voiceLevels(aim.current.envelope),
          width,
          height,
          grains.length / GRAIN,
          aim.current.turns,
        );
        if (calm || !field) {
          grains = to;
          field?.fill(grains, width, height);
        } else turning = { from: grains.slice(), to, at: performance.now() };
      }
      go();
    };

    const sizes = new ResizeObserver(() => {
      const rect = box.getBoundingClientRect();
      if (
        Math.round(rect.width) === width &&
        Math.round(rect.height) === height
      )
        return;
      measure();
      go();
    });
    sizes.observe(box);
    const seen = new IntersectionObserver((entries) => {
      // Several changes can come at once: the last one is where it is now.
      shown = entries.at(-1)?.isIntersecting ?? shown;
      if (shown) go();
    });
    seen.observe(box);
    const theme = new MutationObserver(() => {
      palette = readPalette(box);
      go();
    });
    theme.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    const lost = (event: Event) => {
      event.preventDefault();
      field = null;
      sheet.style.display = "none";
      cancelAnimationFrame(frame);
      frame = 0;
      go();
    };
    sheet.addEventListener("webglcontextlost", lost);
    const follow = (event: PointerEvent) => {
      const rect = box.getBoundingClientRect();
      finger[0] = event.clientX - rect.left;
      finger[1] = event.clientY - rect.top;
      pressed = 1;
      if (!calm && field) go();
    };
    const leave = () => {
      pressed = 0;
    };
    box.addEventListener("pointerdown", follow, { passive: true });
    box.addEventListener("pointermove", follow, { passive: true });
    for (const name of ["pointerup", "pointerleave", "pointercancel"] as const)
      box.addEventListener(name, leave, { passive: true });

    return () => {
      changed.current = null;
      cancelAnimationFrame(frame);
      before = { values, at: performance.now() };
      sizes.disconnect();
      seen.disconnect();
      theme.disconnect();
      sheet.removeEventListener("webglcontextlost", lost);
      box.removeEventListener("pointerdown", follow);
      box.removeEventListener("pointermove", follow);
      for (const name of [
        "pointerup",
        "pointerleave",
        "pointercancel",
      ] as const)
        box.removeEventListener(name, leave);
      field?.end();
      sheet.remove();
      paper?.remove();
    };
  }, []);

  return (
    <div
      ref={host}
      className={styles.stage}
      data-phase={phase}
      role="img"
      aria-label={label}
    />
  );
}
