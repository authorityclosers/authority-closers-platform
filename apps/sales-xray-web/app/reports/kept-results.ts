/** What Results keeps each of its answers under on this device (kept-data.ts);
 *  shell/ahead-steps.ts reads some of them before Results is opened. */
export const KEPT_RESULTS = {
  calls: "results:calls",
  pipeline: "results:pipeline",
  performance: "results:performance",
  sla: "results:sla",
} as const;
