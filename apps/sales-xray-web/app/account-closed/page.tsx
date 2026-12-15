import Link from "next/link";

import { PolicyFooter } from "../policy-footer";
import styles from "../policy-pages.module.css";

/**
 * Where Settings → Security → Delete account lands: the server has closed the
 * account and signed it out everywhere (/v1/me/account-deletion). A plain page
 * that needs no session, like the policy pages.
 */
export default function AccountClosedPage() {
  return (
    <main className={styles.page} data-policy-page="account-closed">
      <header className={styles.top}>
        <Link
          data-sx-feature="account_closed_main_sales_x_ray"
          className={styles.brand}
          href="/"
        >
          Sales X-Ray
        </Link>
      </header>
      <article className={styles.content}>
        <p className={styles.eyebrow}>Delete account</p>
        <h1>Your account is closed</h1>
        <p className={styles.updated}>
          You asked for your Sales X-Ray account to be deleted.
        </p>
        <div className={styles.sections}>
          <section className={styles.section}>
            <p>
              You’re signed out on every device, and nobody can sign in to it
              now. We delete your details, recordings, reports and leads within
              2 days. We’ve emailed you to confirm.
            </p>
            <p>
              Changed your mind? Write to admin@authorityclosers.com before
              then.
            </p>
          </section>
          <section className={styles.section}>
            <ul>
              <li>
                <a
                  data-sx-feature="account_closed_main_how_deletion_works"
                  href="/data-deletion"
                >
                  How deletion works
                </a>
              </li>
              <li>
                <Link
                  data-sx-feature="account_closed_main_back_to_sales_x"
                  href="/"
                >
                  Back to Sales X-Ray
                </Link>
              </li>
            </ul>
          </section>
        </div>
      </article>
      <PolicyFooter />
    </main>
  );
}
