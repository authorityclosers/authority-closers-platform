/**
 * The stages nearest a sale come first wherever leads are picked by stage:
 * Interested, then the stage after the demo or meeting, then the company's
 * other stages of that kind, then the rest in the company's own order. Told
 * by what a stage means (its kind and milestone), never by its name, which
 * every company writes itself. The Board and the stage editor keep the
 * pipeline's own order.
 */

type Means = { kind: string; milestone?: string | null };

const rank = ({ kind, milestone }: Means): number => {
  if (kind !== "interested") return 3;
  if (milestone === "appointment_done") return 1;
  return milestone === "qualified" ? 0 : 2;
};

export function aheadFirst<T extends Means>(stages: readonly T[]): T[] {
  // Without a stage marked as the keen one, the first of its kind leads.
  const keen = stages.some((stage) => rank(stage) === 0)
    ? null
    : stages.find(
        (stage) =>
          stage.kind === "interested" &&
          stage.milestone !== "appointment_booked" &&
          stage.milestone !== "appointment_done",
      );
  const place = (stage: T) => (stage === keen ? 0 : rank(stage));
  return stages
    .map((stage, index) => ({ stage, index }))
    .sort((a, b) => place(a.stage) - place(b.stage) || a.index - b.index)
    .map(({ stage }) => stage);
}
