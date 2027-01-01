import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  REMINDER_PRESETS,
  companyTimes,
  isLaterPreset,
  isReminderPreset,
  laterPresets,
  laterTime,
  lastReminderDay,
  presetTime,
  readLocal,
  reminderWords,
  splitLocal,
  tomorrowMorning,
} from "./reminder-times";

// Owner, 22 Nov 2026: "custom times: any date and time, plus quick presets of
// 1 min, 2 min, 5 min, 15 min, 30 min, 1 h, tomorrow morning".
describe("reminder times", () => {
  const now = new Date(2026, 10, 22, 20, 40, 37, 250);

  // With large text a chip moves to the next row; its words never break.
  it("keeps the words of each time on one line at any text size", () => {
    const css = readFileSync(
      join(process.cwd(), "app/leads/reminder-time.module.css"),
      "utf8",
    );
    const chip = css.match(/\n\.chip\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(chip).toMatch(/white-space:\s*nowrap/);
    expect(chip).toMatch(/min-width:\s*max-content/);
    expect(css.match(/\n\.grid\s*\{([^}]*)\}/)?.[1]).toMatch(
      /flex-wrap:\s*wrap/,
    );
    // The date and the time are never cut either.
    expect(css.match(/\n\.field\s*\{([^}]*)\}/)?.[1]).toMatch(
      /min-width:\s*max-content/,
    );
  });

  it("offers the owner's presets in order", () => {
    expect(REMINDER_PRESETS.map((item) => item.label)).toEqual([
      "In 1 min",
      "In 2 min",
      "In 5 min",
      "In 15 min",
      "In 30 min",
      "In 1 hour",
      "Tomorrow morning",
    ]);
    expect(isReminderPreset("m5")).toBe(true);
    expect(isReminderPreset("evening")).toBe(false);
  });

  // After a talk: the days customers name most, on Tomorrow morning's clock.
  it("adds This evening, In 2 days and Next week after a talk", () => {
    const labels = (at: Date) => laterPresets(at).map((item) => item.label);
    expect(labels(new Date(2026, 10, 23, 15, 0))).toEqual([
      "This evening",
      "In 2 days",
      "Next week",
    ]);
    // 6 pm is less than an hour away, or gone.
    expect(labels(new Date(2026, 10, 23, 17, 30))).toEqual([
      "In 2 days",
      "Next week",
    ]);
    expect(labels(now)).toEqual(["In 2 days", "Next week"]);
    expect(isLaterPreset("days2")).toBe(true);
    expect(isLaterPreset("morning")).toBe(false);
    const three = new Date(2026, 10, 23, 15, 0);
    expect(laterTime("evening", three)).toEqual(new Date(2026, 10, 23, 18, 0));
    expect(laterTime("days2", three)).toEqual(new Date(2026, 10, 25, 10, 0));
    expect(laterTime("week", three)).toEqual(new Date(2026, 10, 30, 10, 0));
    // The team's opening, in its clock.
    expect(
      laterTime("days2", new Date("2026-11-23T15:00:00+05:30"), {
        start: "09:30",
        timezone: "Asia/Kolkata",
      }),
    ).toEqual(new Date("2026-11-25T09:30:00+05:30"));
  });

  it("counts minutes to the second, never rounding to a whole minute", () => {
    for (const [key, minutes] of [
      ["m1", 1],
      ["m2", 2],
      ["m5", 5],
      ["m15", 15],
      ["m30", 30],
      ["hour", 60],
    ] as const) {
      const at = presetTime(key, now);
      expect(at.getTime() - now.getTime()).toBe(minutes * 60_000 - 250);
    }
  });

  it("makes tomorrow morning 10:00, or the team's opening in the team's clock", () => {
    expect(tomorrowMorning(now)).toEqual(new Date(2026, 10, 23, 10, 0));
    const ist = new Date("2026-11-22T23:50:00+05:30");
    expect(
      tomorrowMorning(ist, {
        days: [0, 1, 2, 3, 4, 5],
        start: "09:30",
        timezone: "Asia/Kolkata",
      }).toISOString(),
    ).toBe(new Date("2026-11-23T09:30:00+05:30").toISOString());
    // No working days set: the common 10:00.
    expect(tomorrowMorning(now, { days: [], start: "08:00" })).toEqual(
      new Date(2026, 10, 23, 10, 0),
    );
    // Month end rolls over.
    expect(tomorrowMorning(new Date(2026, 10, 30, 18, 0))).toEqual(
      new Date(2026, 11, 1, 10, 0),
    );
  });

  it("says the exact time: Today 8:42 pm, Tomorrow 10:00 am, or the date", () => {
    const words = (at: Date) => reminderWords(at, now).replace(/\s/g, " ");
    expect(words(presetTime("m2", now))).toBe("Today 8:42 pm");
    expect(words(tomorrowMorning(now))).toBe("Tomorrow 10:00 am");
    expect(words(new Date(2026, 10, 24, 16, 5))).toBe("Tue 24 Nov, 4:05 pm");
  });

  it("offers days up to a year from today, any time of which the desk takes", () => {
    expect(lastReminderDay(now)).toBe("2027-11-22");
    // Through a leap year's 29 February too.
    expect(lastReminderDay(new Date(2027, 2, 1, 9, 0))).toBe("2028-02-29");
    for (const from of [
      new Date(2026, 10, 22, 0, 0),
      now,
      new Date(2026, 10, 22, 23, 59),
      new Date(2027, 11, 31, 23, 59),
    ]) {
      const latest = readLocal(`${lastReminderDay(from)}T23:59`);
      const days = ((latest?.getTime() ?? NaN) - from.getTime()) / 86_400_000;
      expect(days).toBeGreaterThan(364.9);
      expect(days).toBeLessThanOrEqual(366);
    }
  });

  it("splits and reads the phone's date and time fields", () => {
    const at = new Date(2026, 10, 3, 7, 5);
    expect(splitLocal(at)).toEqual({ date: "2026-11-03", time: "07:05" });
    expect(readLocal("2026-11-03T07:05")).toEqual(at);
    expect(readLocal("")).toBeNull();
    expect(readLocal("soon")).toBeNull();
  });
});

describe("the company app's few times", () => {
  const names = (now: Date) => companyTimes(now).map((item) => item.label);
  it("are the ones customers say, in the order of the day", () => {
    // A Friday at noon.
    expect(names(new Date(2027, 0, 1, 12))).toEqual([
      "15 min",
      "1 hour",
      "This evening",
      "Tomorrow morning",
      "Tomorrow evening",
      "Monday",
    ]);
  });
  it("are always ahead, whatever the day and the hour", () => {
    for (let day = 1; day <= 7; day += 1)
      for (let hour = 0; hour < 24; hour += 1) {
        const now = new Date(2027, 0, day, hour, 30);
        const times = companyTimes(now);
        for (const item of times)
          expect(item.at.getTime(), `${now} ${item.label}`).toBeGreaterThan(
            now.getTime(),
          );
        // Two names never mean one moment.
        expect(new Set(times.map((item) => item.at.getTime())).size).toBe(
          times.length,
        );
        const monday = times.find((item) => item.key === "monday");
        expect(monday ? monday.at.getDay() : 1).toBe(1);
      }
  });
  it("leave out an evening that is here, and a Monday that is tomorrow", () => {
    expect(names(new Date(2027, 0, 1, 17, 30))).not.toContain("This evening");
    expect(names(new Date(2027, 0, 3, 12))).not.toContain("Monday");
  });
});
