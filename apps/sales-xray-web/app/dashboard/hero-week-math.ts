/**
 * The last seven days as seven pillars: as high as that day's calls, solid up
 * to those picked up. A day without a call is the ground.
 */
import { pitchOf, type Stairs, type Step } from "./hero-month-math";
import type { HeroDay } from "./hero-now";

/** The highest pillar leaves the words over it their room. */
const ROOM = 0.8;
/** Where the days stand: just over their names. */
const FLOOR = -3.4;
/** With fewer calls than this on its best day a call is this share of it, so
 *  one call is a small block and not a tower. */
const LEAST = 4;

export function weekStairs(week: readonly HeroDay[]): Stairs | null {
  const best = Math.max(0, ...week.map(({ calls }) => calls));
  if (!best) return null;
  const steps: Step[] = week.map(({ calls, connected }, index) => {
    const parts: Step["parts"][number][] = [];
    if (connected > 0)
      parts.push({ kind: "won", to: Math.min(calls, connected) });
    if (calls > connected || !calls) parts.push({ kind: "rest", to: calls });
    return { day: index + 1, parts };
  });
  return {
    steps,
    top: Math.max(LEAST, best) / ROOM,
    past: week.length,
    firstComing: null,
    firstSlipping: null,
    reached: false,
    pitch: pitchOf(week.length),
    fill: 0.8,
    floor: FLOOR,
    depth: 2.4,
  };
}

const WEEKDAY = new Intl.DateTimeFormat("en-IN", {
  weekday: "short",
  timeZone: "Asia/Kolkata",
});

/** "Mon"; the last one is today. */
export const dayName = (day: string, today: boolean) =>
  today ? "Today" : WEEKDAY.format(new Date(`${day}T12:00:00+05:30`));

export const weekSum = (week: readonly HeroDay[]) =>
  week.reduce(
    (sum, day) => ({
      calls: sum.calls + day.calls,
      connected: sum.connected + day.connected,
      won: sum.won + day.won,
      leads: sum.leads + day.leads,
    }),
    { calls: 0, connected: 0, won: 0, leads: 0 },
  );
