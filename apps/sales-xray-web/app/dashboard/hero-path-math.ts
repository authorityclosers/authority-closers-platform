/**
 * A company's first five steps, each one true or not yet: it is here, its first
 * lead, first call, first yes, first sale. A later step that is done carries
 * those before it.
 */
import { pitchOf, type Stairs } from "./hero-month-math";
import type { HomeNow } from "./hero-now";

export const PATH = ["company", "lead", "call", "yes", "sale"] as const;
export type PathKey = (typeof PATH)[number];

export type Path = {
  /** So many of the five are done: 1 to 5. */
  done: number;
  /** The one to do now; null: all are done. */
  next: PathKey | null;
};

export function pathOf(
  company: Pick<HomeNow, "leads" | "called" | "warm" | "sold">,
): Path {
  // Without a lead there is no other step, whatever was here before.
  if (!company.leads) return { done: 1, next: "lead" };
  const is = [
    true,
    company.leads > 0,
    company.called,
    company.warm > 0,
    company.sold > 0,
  ];
  const done = is.lastIndexOf(true) + 1;
  return { done, next: PATH[done] ?? null };
}

export function pathStairs({ done }: Path): Stairs {
  return {
    steps: PATH.map((_, index) => ({
      day: index + 1,
      parts: [
        {
          kind: index < done ? "won" : index === done ? "coming" : "open",
          to: index + 1.6,
        },
      ],
    })),
    top: PATH.length + 0.6,
    past: done,
    firstComing: done < PATH.length ? done : null,
    firstSlipping: null,
    reached: done === PATH.length,
    pitch: pitchOf(PATH.length),
  };
}
