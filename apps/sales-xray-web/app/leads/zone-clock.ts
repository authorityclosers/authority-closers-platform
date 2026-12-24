/**
 * A moment on a wall clock, in a time zone (the phone's own when none): its
 * date and its minutes into the day. A zone's clock is made once: making one is
 * the slow part, and an open lead asks for a dozen at every draw.
 */
const clocks = new Map<string, Intl.DateTimeFormat>();

function clockIn(timeZone?: string): Intl.DateTimeFormat {
  // The phone's own zone can change while the app is open, so it isn't kept.
  const kept = timeZone ? clocks.get(timeZone) : undefined;
  if (kept) return kept;
  const made = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
  });
  if (timeZone) clocks.set(timeZone, made);
  return made;
}

export function wallClock(at: Date, timeZone?: string) {
  const parts = Object.fromEntries(
    clockIn(timeZone)
      .formatToParts(at)
      .map((part) => [part.type, part.value]),
  );
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
  };
}
