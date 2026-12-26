"use client";

/**
 * What is read ahead at a start (ahead.ts), in the order people go there, each
 * kept under the name its own screen opens with. Nothing here is asked for a
 * role that may not see it: the server would refuse, and the app asks nothing
 * it knows to be refused.
 *
 * Only small answers. Results' two reports counted over a whole period wait
 * until their time on the server is known (COUNTED_AHEAD).
 */
import { chatRequest, LAST_CHATS } from "../ask-dipak/chat-state";
import { readCallSummary } from "../dashboard/dashboard-data";
import { KEPT_LEAKAGE } from "../leakage/leakage-client";
import {
  deskRequest,
  readPerformance,
  readTasks,
  type ListMore,
} from "../leads/leads-client";
import {
  lastListAsked,
  leadDataAge,
  listQuestion,
  readFirstLeads,
  type ListAsk,
} from "../leads/list-cache";
import { readPipelineReport } from "../leads/pipeline/pipeline-client";
import { keptTasks } from "../leads/task-words";
import { waCall } from "../leads/whatsapp-client";
import type { OrgRole } from "../organisation/organisation-api";
import { can } from "../organisation/roles";
import { KEPT_MONTHS } from "../performance/growth-months";
import { KEPT_RESULTS } from "../reports/kept-results";
import type { AheadStep } from "./ahead";
import { keepAnswer, keptAge, refusedKept } from "./kept-data";

/** Off until both have been timed on the server for a big company. */
const COUNTED_AHEAD = false;

export function aheadSteps(owner: string, role: OrgRole): AheadStep[] {
  const team = can(role, "team.view");
  const works = team || can(role, "leads.work");

  /** An answer kept as it came, under its screen's own name. */
  const answer = <T>(
    name: string,
    read: (signal: AbortSignal) => Promise<T>,
    reads = 1,
  ): AheadStep => ({
    name,
    reads,
    age: () => keptAge(owner, name),
    read: async (signal) => {
      try {
        const value = await read(signal);
        if (!signal.aborted) keepAnswer(owner, name, value);
      } catch (error) {
        refusedKept(owner, name, error);
        throw error;
      }
    },
  });

  return [
    ...(works ? lists(owner, team ? "team" : "mine") : []),
    ...(works
      ? [
          answer(KEPT_MONTHS, async (signal) => {
            const { months } = await deskRequest<{ months?: unknown }>(
              "/performance/months",
              { signal },
            );
            return Array.isArray(months) ? (months as unknown[]) : [];
          }),
          answer(KEPT_RESULTS.calls, readCallSummary),
        ]
      : []),
    ...(works && COUNTED_AHEAD
      ? [
          answer(KEPT_RESULTS.pipeline, (signal) =>
            readPipelineReport({ days: 30 }, signal),
          ),
        ]
      : []),
    ...(team && COUNTED_AHEAD
      ? [
          answer(KEPT_RESULTS.performance, (signal) =>
            readPerformance(7, signal),
          ),
        ]
      : []),
    ...(team
      ? [
          answer(KEPT_RESULTS.sla, (signal) =>
            waCall<unknown>("/reports/sla", { signal }),
          ),
          answer(KEPT_LEAKAGE, (signal) =>
            deskRequest<unknown>("/leakage", { signal }),
          ),
        ]
      : []),
    answer(LAST_CHATS, async (signal) => {
      const { conversations } = await chatRequest<{ conversations: unknown }>(
        "",
        { signal },
      );
      return conversations;
    }),
    // One after the other too: the page needs all three to open.
    ...(can(role, "leads.work")
      ? [
          answer(
            keptTasks(),
            async (signal) => {
              const overdue = await readTasks("overdue", signal);
              const today = await readTasks("today", signal);
              const upcoming = await readTasks("upcoming", signal);
              return { overdue, today, upcoming };
            },
            3,
          ),
        ]
      : []),
  ];
}

/** The list opened last, then the tabs beside it, on the side it was on. */
function lists(owner: string, scope: ListAsk["scope"]): AheadStep[] {
  const last = lastListAsked(owner);
  const side: NonNullable<ListMore["side"]> =
    last?.more?.side === "cold" || last?.more?.side === "all"
      ? last.more.side
      : "inbound";
  // The desktop layout asks for fresh leads only (leads-page.tsx).
  const fresh =
    document.documentElement.getAttribute("data-ui") === "calm"
      ? ({ fresh: "1" } as const)
      : {};
  const tabs: ListAsk["more"][] = [
    ...(last && last.scope === scope ? [last.more] : []),
    ...(["follow_ups", "interested", "all"] as const).map((view) => ({
      side,
      view,
      ...fresh,
    })),
  ];
  const asks: ListAsk[] = tabs.map((more) => ({
    scope,
    stage: null,
    search: "",
    test: false,
    pipeline: null,
    more,
  }));
  const seen = new Set<string>();
  return asks.flatMap((ask) => {
    const name = `list:${listQuestion(ask)}`;
    if (seen.has(name)) return [];
    seen.add(name);
    return [
      {
        name,
        reads: 1,
        age: () => leadDataAge(owner, name),
        read: (signal) => readFirstLeads(owner, ask, signal),
      },
    ];
  });
}
