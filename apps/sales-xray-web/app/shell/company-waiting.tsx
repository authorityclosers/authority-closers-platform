import { CallRowsSkeleton } from "../calls/call-rows-skeleton";
import css from "../calls/company-calls.module.css";
import { Skeleton } from "../ui/kit";
import styles from "./company-work.module.css";

/**
 * A company page before it is known: the head, a title, a list and the bar, in
 * the places CompanyWork gives them. From sign-in until Home is there, every
 * step shows this one page, so nothing on it moves from step to step.
 */
export function CompanyWaiting({
  label = "Checking your company",
}: {
  label?: string;
}) {
  return (
    <div className={styles.frame} data-company-waiting="">
      <div className={`${styles.head} ${styles.waitingHead}`}>
        <Skeleton width={132} height={30} />
      </div>
      <main className={css.page}>
        <Skeleton width="62%" height={36} />
        <CallRowsSkeleton label={label} rows={5} />
      </main>
      <div className={`${styles.tabs} ${styles.waitingBar}`} aria-hidden />
    </div>
  );
}
