"use client";

/**
 * Home is about sales. The lists beside Sales get one quiet line each, and
 * only when somebody there waits: "Partners: 6 waiting for your reply."
 */

import { ChevronRight } from "lucide-react";
import Link from "next/link";

import { otherLists, waitingLine, type ListCount } from "../leads/lists/lists";
import styles from "./other-lists.module.css";

const MOST = 3;

export function OtherLists({
  lists,
}: {
  lists: readonly ListCount[] | null | undefined;
}) {
  const lines = otherLists(lists)
    .map((list) => ({ list, line: waitingLine(list) }))
    .filter((item) => item.line !== null)
    .slice(0, MOST);
  if (!lines.length) return null;
  return (
    <ul className={styles.lists} aria-label="Other lists">
      {lines.map(({ list, line }) => (
        <li key={list.key}>
          <Link
            href={`/leads?pipeline=${encodeURIComponent(list.key)}`}
            data-sx-feature="home_other_list_open"
          >
            <span>
              <b>{list.name}:</b> {line}.
            </span>
            <ChevronRight size={16} aria-hidden="true" />
          </Link>
        </li>
      ))}
    </ul>
  );
}
