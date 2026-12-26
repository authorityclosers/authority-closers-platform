import { afterEach, beforeEach, expect, it, vi } from "vitest";

const said = vi.hoisted(() => vi.fn());
vi.mock("../leads/ai-replies-client", () => ({ sayHere: said }));

import { LeadsError } from "../leads/leads-client";
import {
  closeAlert,
  HERE_EVERY_MS,
  resetHere,
  showDoing,
  standIn,
  startHere,
} from "./here";

const settle = () => vi.advanceTimersByTimeAsync(0);
const bodies = () => said.mock.calls.map((call) => call[0]);
const alert = (key: string, mark = `${key}:1`) => ({
  key,
  mark,
  leadId: key,
  channel: "whatsapp",
});

beforeEach(() => {
  vi.useFakeTimers();
  said.mockReset();
  said.mockResolvedValue({ turn: null, alerts: [] });
});
afterEach(() => {
  resetHere();
  vi.useRealTimers();
});

it("is one request for the app every twenty seconds, and says the open chat", async () => {
  const stop = startHere();
  await settle();
  expect(bodies()).toEqual([{ front: true }]);
  const leave = standIn("l1", "whatsapp");
  await settle();
  expect(bodies().at(-1)).toEqual({
    front: true,
    leadId: "l1",
    channel: "whatsapp",
  });
  await vi.advanceTimersByTimeAsync(HERE_EVERY_MS * 3);
  expect(said).toHaveBeenCalledTimes(5);
  leave();
  await settle();
  expect(bodies().at(-1)).toEqual({ front: true });
  stop();
  await vi.advanceTimersByTimeAsync(HERE_EVERY_MS * 3);
  expect(said).toHaveBeenCalledTimes(6);
});

it("says typing once, again only with new keys, and ends with an empty box", async () => {
  const stop = startHere();
  standIn("l1", "whatsapp");
  await settle();
  said.mockClear();
  showDoing("typing");
  showDoing("typing");
  await settle();
  expect(bodies()).toEqual([
    { front: true, leadId: "l1", channel: "whatsapp", doing: "typing" },
  ]);
  // No key since: AI isn't held longer than from the last one.
  await vi.advanceTimersByTimeAsync(HERE_EVERY_MS);
  expect(said).toHaveBeenCalledTimes(1);
  showDoing("typing");
  await vi.advanceTimersByTimeAsync(HERE_EVERY_MS);
  expect(bodies().at(-1)).toMatchObject({ doing: "typing" });
  showDoing(null);
  await settle();
  expect(bodies().at(-1)).not.toHaveProperty("doing");
  stop();
});

it("stops asking where there are no leads", async () => {
  said.mockRejectedValue(new LeadsError("No", 403));
  const stop = startHere();
  await settle();
  await vi.advanceTimersByTimeAsync(HERE_EVERY_MS * 5);
  expect(said).toHaveBeenCalledTimes(1);
  stop();
});

it("shows a chat that needs them until it is closed, opened, or a new notice", async () => {
  const { alertsNow } = await import("./here");
  said.mockResolvedValue({ alerts: [alert("l1"), alert("l2")] });
  const stop = startHere();
  await settle();
  expect(alertsNow().map((each) => each.key)).toEqual(["l1", "l2"]);
  closeAlert("l1:1");
  expect(alertsNow().map((each) => each.key)).toEqual(["l2"]);
  // Still waiting on the server: closed stays closed.
  await vi.advanceTimersByTimeAsync(HERE_EVERY_MS);
  expect(alertsNow().map((each) => each.key)).toEqual(["l2"]);
  // Opened: its line goes too, and doesn't come back on leaving.
  const leave = standIn("l2", "whatsapp");
  expect(alertsNow()).toEqual([]);
  leave();
  await vi.advanceTimersByTimeAsync(HERE_EVERY_MS);
  expect(alertsNow()).toEqual([]);
  said.mockResolvedValue({ alerts: [alert("l1", "l1:2")] });
  await vi.advanceTimersByTimeAsync(HERE_EVERY_MS);
  expect(alertsNow().map((each) => each.mark)).toEqual(["l1:2"]);
  stop();
});

it("while the keys go, typing is said again about every twenty seconds, never without a key", async () => {
  const stop = startHere();
  standIn("l1", "whatsapp");
  await settle();
  await vi.advanceTimersByTimeAsync(5_000);
  said.mockClear();
  // A key every second for a minute: at 0, 20 and 40 s, and the clock's own.
  for (let second = 0; second < 60; second += 1) {
    showDoing("typing");
    await vi.advanceTimersByTimeAsync(1_000);
  }
  const typed = bodies().filter((body) => body.doing === "typing").length;
  expect(typed).toBeGreaterThanOrEqual(3);
  expect(typed).toBeLessThanOrEqual(6);
  said.mockClear();
  await vi.advanceTimersByTimeAsync(40_000);
  expect(bodies().filter((body) => body.doing).length).toBeLessThanOrEqual(1);
  stop();
});
