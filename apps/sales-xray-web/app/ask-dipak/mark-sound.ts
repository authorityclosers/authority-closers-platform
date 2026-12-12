/**
 * The little sound under the Ask Dipak mark as it draws on the empty chat
 * (owner, live bench, 12 Dec 2026: "gol-gol ghoomta hai uske animation pe
 * sound effect"): a soft pop as the bubble appears, a light rising glide as
 * the "?" draws, and a glassy tick as the dot lands, timed to the mark's own
 * animation (chat.module.css: pop 0 s, draw 0.32-0.82 s, dot 0.72-1.22 s).
 * Drawn live with Web Audio, quiet, and only after a tap, so it never plays
 * on a cold page load; it fails silently everywhere.
 */

let ctx: AudioContext | null = null;

function audio(): AudioContext | null {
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

/** A short tone with a quick attack and a soft fall. */
function tone(
  at: AudioContext,
  {
    from,
    to = from,
    start,
    length,
    gain,
    type = "sine",
  }: {
    from: number;
    to?: number;
    start: number;
    length: number;
    gain: number;
    type?: OscillatorType;
  },
) {
  const osc = at.createOscillator();
  const amp = at.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(from, start);
  if (to !== from)
    osc.frequency.exponentialRampToValueAtTime(to, start + length * 0.8);
  amp.gain.setValueAtTime(0.0001, start);
  amp.gain.exponentialRampToValueAtTime(gain, start + 0.015);
  amp.gain.exponentialRampToValueAtTime(0.0001, start + length);
  osc.connect(amp).connect(at.destination);
  osc.start(start);
  osc.stop(start + length + 0.05);
}

/** True when the page was just tapped, so a browser will let it play. */
function tapped(): boolean {
  const activation = (
    navigator as Navigator & { userActivation?: { isActive: boolean } }
  ).userActivation;
  return activation ? activation.isActive : true;
}

export function playMarkSound(): void {
  try {
    if (!tapped()) return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const at = audio();
    if (!at) return;
    const now = at.currentTime + 0.03;
    // The bubble pops in.
    tone(at, { from: 220, to: 440, start: now, length: 0.16, gain: 0.05 });
    // The "?" draws.
    tone(at, {
      from: 523.25,
      to: 784,
      start: now + 0.32,
      length: 0.42,
      gain: 0.022,
      type: "triangle",
    });
    // The dot lands: a glassy tick with a soft overtone.
    tone(at, { from: 1318.5, start: now + 0.8, length: 0.5, gain: 0.05 });
    tone(at, { from: 2637, start: now + 0.8, length: 0.3, gain: 0.012 });
  } catch {
    // No sound is fine; the mark still draws.
  }
}
