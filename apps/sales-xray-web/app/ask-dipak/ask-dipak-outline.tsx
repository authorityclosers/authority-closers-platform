"use client";

/**
 * Ask Dipak while it opens. Its home has a head of its own in place of the
 * workspace's bar (chat.module.css), so its outline has that head from the
 * first frame and nothing moves up when the page comes: History, Chat |
 * Lessons and New chat, then the lessons page's first cards at their own
 * heights. A lesson, a topic or Search keeps the workspace's bar, and so does
 * its outline. Light enough for the app's root loading screen.
 */
import { AcquisitionShell } from "../acquisition-shell";
import { PageSkeleton } from "../shell/page-skeleton";
import { Skeleton } from "../ui/kit";
import styles from "./ask-dipak-outline.module.css";
import { parseView } from "./nav";

/** True where an address opens the home itself, not one of its screens. */
export function opensAskHome(href: string): boolean {
  const query = href.split("#")[0].split("?")[1] ?? "";
  const { kind } = parseView(new URLSearchParams(query));
  return kind === "home" || kind === "history";
}

function HomeOutline() {
  return (
    <div className={styles.home} aria-busy="true" data-ask-outline="">
      <div className={styles.head} aria-hidden="true">
        <Skeleton width={24} height={24} radius={8} />
        <Skeleton width={158} height={42} radius="pill" />
        <Skeleton width={24} height={24} radius={8} />
      </div>
      <div className={styles.body} aria-hidden="true">
        <Skeleton height={52} radius={18} />
        <Skeleton height={67} radius={18} />
        <div className={styles.pinned}>
          <Skeleton width={104} height={14} />
          <Skeleton width="86%" height={12} />
        </div>
        <Skeleton width={132} height={14} />
        <div className={styles.topics}>
          {Array.from({ length: 10 }, (_, key) => (
            <Skeleton key={key} height={116} radius={18} />
          ))}
        </div>
      </div>
    </div>
  );
}

export function AskDipakOutline({ home = true }: { home?: boolean }) {
  return (
    <AcquisitionShell
      authenticated={false}
      loading
      active="coaching"
      pageName="Ask Dipak"
    >
      <h1 className={styles.hear}>Ask Dipak</h1>
      {home ? <HomeOutline /> : <PageSkeleton variant="list" />}
    </AcquisitionShell>
  );
}
