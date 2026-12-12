/**
 * Phone setup's little sounds and taps (owner, 12 Dec 2026: "a good sound
 * effect" when a permission is granted, and an organic "don't skip" buzz).
 * The granted tick plays the library's Warm V2 success (the owner's pick);
 * the plea buzz is drawn live with Web Audio. A browser lets a page make sound
 * only after a tap, so the walk primes it on the button tap that asks.
 * Everything here fails silently: no sound or no buzz never breaks setup.
 */

import { playSound } from "../sounds/player";

type Ctx = AudioContext;

let ctx: Ctx | null = null;

function audio(): Ctx | null {
  if (typeof window === "undefined") return null;
  try {
    if (!ctx) {
      const Make =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!Make) return null;
      ctx = new Make();
    }
    if (ctx.state === "suspended") void ctx.resume().catch(() => undefined);
    return ctx;
  } catch {
    return null;
  }
}

/** On a tap: wake the sound so the chime can play once Android answers. */
export function primeChime(): void {
  audio();
}

/** One glassy bell note: a sine, a soft overtone, a quick fade. */
function note(
  at: Ctx,
  freq: number,
  start: number,
  length: number,
  gain: number,
) {
  const out = at.createGain();
  out.gain.setValueAtTime(0.0001, start);
  out.gain.exponentialRampToValueAtTime(gain, start + 0.012);
  out.gain.exponentialRampToValueAtTime(0.0001, start + length);
  out.connect(at.destination);
  for (const [ratio, level, type] of [
    [1, 1, "sine"],
    [2.01, 0.28, "sine"],
    [3.98, 0.08, "triangle"],
  ] as const) {
    const osc = at.createOscillator();
    const amp = at.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq * ratio, start);
    amp.gain.value = level;
    osc.connect(amp).connect(out);
    osc.start(start);
    osc.stop(start + length + 0.05);
  }
}

/** Granted: two rising bell notes and a light tap. */
export function playChime(): void {
  buzz(14);
  // The owner's pick (12 Dec 2026, "Use Warm V2"): the library's Warm V2
  // success, the same family as every other Sales X-Ray sound. The two
  // made-up notes stay only where the file can't play.
  if (playSound("warm-v2.success")) return;
  const at = audio();
  if (!at || at.state !== "running") return;
  const now = at.currentTime + 0.02;
  note(at, 1046.5, now, 0.42, 0.07); // C6
  note(at, 1567.98, now + 0.09, 0.62, 0.06); // G6
}

/** Not now: a soft low "mm-mm", two short pulses. */
export function playPlead(): void {
  buzz([22, 60, 22]);
  const at = audio();
  if (!at || at.state !== "running") return;
  const now = at.currentTime + 0.02;
  note(at, 392, now, 0.16, 0.045); // G4
  note(at, 349.23, now + 0.14, 0.24, 0.045); // F4
}

function buzz(pattern: number | number[]): void {
  try {
    navigator.vibrate?.(pattern);
  } catch {
    // No vibration motor or no permission: the look is enough.
  }
}
