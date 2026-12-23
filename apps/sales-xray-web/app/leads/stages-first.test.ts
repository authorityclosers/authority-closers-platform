import { expect, it } from "vitest";

import { inWorkView } from "./lead-moves";
import { aheadFirst } from "./stages-first";

const stage = (key: string, kind: string, milestone: string) => ({
  key,
  kind,
  milestone,
});
const keys = (list: { key: string }[]) => list.map(({ key }) => key);

it("puts the keen leads and the demo done first, the rest in the company's order", () => {
  const list = [
    stage("fresh", "new", "lead"),
    stage("talking", "follow_up", "contacted"),
    stage("no_answer", "not_connected", "unreachable"),
    stage("warm", "interested", "qualified"),
    stage("visit_fixed", "interested", "appointment_booked"),
    stage("visited", "interested", "appointment_done"),
    stage("sold", "won", "won"),
    stage("gone", "lost", "lost"),
  ];
  expect(keys(aheadFirst(list))).toEqual([
    "warm",
    "visited",
    "visit_fixed",
    "fresh",
    "talking",
    "no_answer",
    "sold",
    "gone",
  ]);
  // The company's own list stays as it was.
  expect(list[0].key).toBe("fresh");
});

it("takes the first stage of the kind where none is marked as the keen one", () => {
  expect(
    keys(
      aheadFirst([
        stage("fresh", "new", "lead"),
        stage("booked", "interested", "appointment_booked"),
        stage("hot", "interested", "other"),
        stage("met", "interested", "appointment_done"),
      ]),
    ),
  ).toEqual(["hot", "met", "booked", "fresh"]);
  expect(keys(aheadFirst([stage("a", "new", "lead")]))).toEqual(["a"]);
});

it("keeps a lead on the Interested tab only while its stage is of that kind", () => {
  const view = { view: "interested" } as const;
  const row = { step: null, next_action_at: null };
  expect(inWorkView({ ...row, stage: "interested" }, view)).toBe(true);
  expect(inWorkView({ ...row, stage: "won" }, view)).toBe(false);
  expect(inWorkView({ ...row, stage: "follow_up" }, view)).toBe(false);
});
