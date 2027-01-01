"use client";

/**
 * One's own day on the team's Home: today's tasks and the follow-ups one
 * promised for today, in one list by time, the late ones first. A day with
 * neither has nothing here, so its plate is not there at all (home-rail.tsx).
 */
import { usePlateCount } from "./home-rail";
import type { FloorSide } from "./home-side";
import type { HomeDesk } from "./my-day-client";
import {
  followUpsDay,
  nextFollowUps,
  TodaysList,
  useTaskList,
} from "./seller-home";

export function MineToday({
  desk,
  side,
  named = null,
}: {
  desk: HomeDesk;
  side: FloorSide;
  /** The lead that already stands over this as the next one. */
  named?: string | null;
}) {
  const { tasks, late, failed, reload, done } = useTaskList(true);
  const upcoming = nextFollowUps(desk.sides, side).filter(
    (lead) => lead.lead_id !== named,
  );
  const follow = upcoming.filter(
    (lead) =>
      lead.next_action_at !== null &&
      followUpsDay(lead.next_action_at) === "today",
  );
  const list = tasks && [
    ...late.filter((one) => !tasks.some((t) => t.task_id === one.task_id)),
    ...tasks,
  ];
  const open = (list ?? []).filter((task) => task.status !== "done");
  usePlateCount(open.length + follow.length);
  if (!failed && !list?.length && !follow.length) return null;
  return (
    <TodaysList
      title="Your day"
      side={side === "cold" ? "cold" : "inbound"}
      own={{ upcoming }}
      me={desk.me?.person_id ?? null}
      tasks={list}
      failed={failed}
      onDone={done}
      onRetry={reload}
      onMoved={reload}
    />
  );
}
