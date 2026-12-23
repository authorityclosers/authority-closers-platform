/**
 * Calls while they load. Apart from phone-calls.tsx: Home draws this outline
 * and needs nothing else of the Calls page.
 */
import { Skeleton } from "../ui/kit";
import styles from "./phone-calls.module.css";

/** Three rows in the list's final shape while the calls load. */
export function CallRowsSkeleton({
  label,
  rows = 3,
}: {
  label: string;
  rows?: number;
}) {
  return (
    <ol className={styles.list} aria-busy="true" aria-label={label}>
      {Array.from({ length: rows }, (_, index) => (
        <li key={index} className={styles.skeleton}>
          <Skeleton width={36} height={36} radius="circle" />
          <span>
            <Skeleton width="55%" height={14} />
            <Skeleton width="35%" height={12} />
          </span>
        </li>
      ))}
    </ol>
  );
}
