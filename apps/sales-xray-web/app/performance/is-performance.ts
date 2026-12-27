import type { Performance } from "../leads/leads-client";

/** Whether a kept answer (shell/last-answer.ts) has what is drawn from it. */
export const isPerformance = (value: unknown) =>
  typeof (value as Performance).current.calls === "number" &&
  typeof (value as Performance).previous.calls === "number" &&
  Array.isArray((value as Performance).sellers);
