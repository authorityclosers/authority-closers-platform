import { useEffect, useSyncExternalStore, type RefObject } from "react";

/**
 * How Tasks stood last on this device: a list each for what is late, today's
 * and what is coming, with how many rows and how tall. Its outline waits in
 * that shape, so nothing on the page moves when the tasks come (23 Dec 2026).
 * Sizes only: never a task's words.
 */
const KEY = "sx:tasks-room";
/** Rows the outline draws of a longer list; the rest lies below the window. */
const MOST = 9;

export type TasksRoom = readonly { rows: number; height: number }[];

/** Never opened here yet, or no task then: one short list. */
const FIRST: TasksRoom = [{ rows: 3, height: 224 }];

const read = (): string => {
  try {
    return window.localStorage.getItem(KEY) ?? "";
  } catch {
    return "";
  }
};
const subscribeNothing = () => () => {};

/** "3x224 1x76": rows by height, a list each. */
function roomOf(kept: string): TasksRoom {
  const lists = kept
    .split(" ")
    .map((list) => /^(\d{1,2})x(\d{2,4})$/.exec(list))
    .flatMap((found) =>
      found ? [{ rows: Number(found[1]), height: Number(found[2]) }] : [],
    );
  return lists.length > 0 && lists.length <= 3 ? lists : FIRST;
}

export function useTasksRoom(): TasksRoom {
  return roomOf(useSyncExternalStore(subscribeNothing, read, () => ""));
}

/** The lists as they stand now, for the next opening. */
export function useKeepTasksRoom(
  groups: RefObject<HTMLElement | null>,
  counts: string,
) {
  useEffect(() => {
    if (!counts || !groups.current) return;
    const room = [...groups.current.querySelectorAll("ol")].map((list) => {
      const rows = Math.max(1, list.childElementCount);
      const height = list.offsetHeight;
      return rows > MOST
        ? `${MOST}x${Math.round((height * MOST) / rows)}`
        : `${rows}x${height}`;
    });
    try {
      window.localStorage.setItem(KEY, room.join(" "));
    } catch {
      // Not kept this time: the next opening waits with one short list.
    }
  }, [counts, groups]);
}
