import Image from "next/image";
import Link from "next/link";
import {
  ArrowRight,
  Building2,
  ChevronRight,
  ClipboardPen,
  Clock,
  Globe,
  Info,
  Lock,
  Plus,
  Search,
  Upload,
  User,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import {
  amount,
  dateText,
  recent,
  stepHref,
  type Catalogue,
  type Page,
} from "./data";
import { Marks } from "./frame";
import styles from "./wizard.module.css";

const facebook = "/v1/lead-desk/meta/connect?wizard=1";

const otherSources = [
  {
    title: "Your website",
    text: "Forms on your own website",
    href: "/settings/sources",
    icon: Globe,
  },
  {
    title: "Google Ads lead forms",
    text: "Lead forms inside Google Ads",
    href: "/settings/apps",
    icon: null,
  },
  {
    title: "Another app",
    text: "Connect through a webhook",
    href: "/settings/sources",
    icon: ClipboardPen,
  },
];

export function Sources({
  catalogue,
  resume,
}: {
  catalogue: Catalogue | null;
  resume: boolean;
}) {
  const [query, setQuery] = useState("");
  const live = catalogue?.pages.filter((page) => page.active) ?? [];
  const sources = otherSources.filter((source) =>
    `${source.title} ${source.text}`
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  return (
    <>
      <h1>Where do your leads come from?</h1>
      <p className={styles.helper}>Select one. You can add more later.</p>
      <div className={styles.sourceGrid}>
        <article className={styles.hero}>
          <Marks size={46} />
          <h2>Meta Lead Ads</h2>
          <p>
            Lead forms in your Facebook and Instagram ads. One connection covers
            both.
          </p>
          <div className={styles.sourceActions}>
            {!!live.length && (
              <span className={styles.sourceFact}>
                <span className={styles.liveDot} />
                <b>{live[0].name}</b> is sending leads · {live.length} of{" "}
                {catalogue?.pages.length} Pages connected
              </span>
            )}
            <Link className={styles.primary} href={stepHref("page")}>
              {resume ? "Continue Meta setup" : "Set up Meta Lead Ads"}
              <ArrowRight size={16} />
            </Link>
          </div>
        </article>
        <article className={styles.tile}>
          <span className={styles.iconWell}>
            <Upload size={20} />
          </span>
          <h2>A file or Google Sheet</h2>
          <p>Excel or CSV once, or a live Google Sheet</p>
          <div className={styles.sourceActions}>
            <Link className={styles.secondary} href="/leads?import=file">
              Add a file
            </Link>
            <Link href="/leads?import=google">Add a sheet</Link>
          </div>
        </article>
      </div>
      <div className={styles.moreHeader}>
        <h2>More sources</h2>
        <label className={styles.field}>
          <Search size={16} />
          <input
            type="search"
            placeholder="Search sources"
            aria-label="Search sources"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
      </div>
      <div className={styles.otherSources}>
        {sources.map(({ title, text, icon: Icon, href }) => (
          <Link className={styles.otherSource} href={href} key={title}>
            <span className={styles.iconWell}>
              {Icon ? (
                <Icon size={18} />
              ) : (
                <Image
                  src="/connect-leads/google-ads.svg"
                  alt=""
                  width={22}
                  height={22}
                  unoptimized
                />
              )}
            </span>
            <span>
              <b>{title}</b>
              <small>{text}</small>
            </span>
            <ChevronRight size={16} />
          </Link>
        ))}
        {!sources.length && <p>No sources match your search.</p>}
      </div>
    </>
  );
}

export function PageAvatar({ page, size }: { page: Page; size: number }) {
  const [failed, setFailed] = useState<string>();
  return (
    <span className={styles.pageIcon}>
      {page.picture && failed !== page.picture ? (
        <Image
          src={page.picture}
          alt=""
          width={size}
          height={size}
          unoptimized
          referrerPolicy="no-referrer"
          onError={() => setFailed(page.picture ?? undefined)}
        />
      ) : (
        <Building2 size={Math.round(size * 0.55)} aria-hidden="true" />
      )}
    </span>
  );
}

export function PageBadge({
  page,
  children,
}: {
  page: Page;
  children?: ReactNode;
}) {
  return (
    <div className={styles.context}>
      <PageAvatar page={page} size={24} />
      <b>{page.name}</b>
      {children}
    </div>
  );
}

const outcomes: Record<string, string> = {
  connected: "Facebook is connected. Choose the Page that sends your leads.",
  nopages:
    "Facebook didn’t share a Page you can use here. Select your Page when Facebook asks.",
  cancelled: "You closed Facebook before finishing. You can try again.",
  failed: "Facebook sign-in did not finish. Try again.",
};

export function PagePicker({
  catalogue,
  picked,
  pick,
  outcome,
  workspace,
}: {
  catalogue: Catalogue;
  picked: string | undefined;
  pick: (id: string) => void;
  outcome: string | null;
  workspace?: string;
}) {
  const live = catalogue.pages.filter((page) => page.active);
  const choices = catalogue.pages
    .filter((page) => !page.active)
    .sort((a, b) => b.leads_7 - a.leads_7 || a.name.localeCompare(b.name));
  return (
    <>
      <div className={styles.context}>
        <Marks />
        Meta Lead Ads
      </div>
      <h1>Which Page do these leads come from?</h1>
      <p className={`${styles.helper} ${styles.scope}`}>
        <Lock size={13} aria-hidden="true" />
        <span>
          Showing{" "}
          {workspace ? (
            <>
              <b>{workspace}</b>’s Pages only.
            </>
          ) : (
            "this workspace’s Pages only."
          )}
        </span>
      </p>
      {outcome && outcomes[outcome] && (
        <p className={styles.notice} role="status">
          <Info size={17} />
          {outcomes[outcome]}
        </p>
      )}
      <div className={styles.pageGrid}>
        <section>
          <div className={styles.sectionHead}>
            <h2>Connect a Page</h2>
            <span>{amount(choices.length, "Page")} ready to connect</span>
          </div>
          <div className={styles.pageChoices}>
            {choices.map((page) => (
              <label
                className={styles.pageChoice}
                key={page.page_id}
                data-picked={picked === page.page_id}
              >
                <PageAvatar page={page} size={64} />
                <span className={styles.choiceName}>{page.name}</span>
                <span className={styles.muted}>
                  {page.problem || "Ready to connect from Facebook"}
                </span>
                <span className={styles.stats}>
                  <span>
                    <b>{recent(page.last_lead_at)}</b>
                    <small>last lead</small>
                  </span>
                  <span>
                    <b>{page.leads_7}</b>
                    <small>leads, 7 days</small>
                  </span>
                  <span>
                    <b>{page.form_count ?? "—"}</b>
                    <small>forms</small>
                  </span>
                </span>
                <span className={styles.selection}>
                  <input
                    type="radio"
                    name="page"
                    checked={picked === page.page_id}
                    onChange={() => pick(page.page_id)}
                  />
                  {picked === page.page_id ? "Selected" : "Select Page"}
                </span>
              </label>
            ))}
          </div>
          {catalogue.configured ? (
            <a className={styles.addPage} href={facebook}>
              <span className={styles.iconWell}>
                <Plus size={22} />
              </span>
              <span>
                <b>
                  {choices.length
                    ? "Connect another Page"
                    : "Add a Page from Facebook"}
                </b>
                <small>
                  Pick your Page on Facebook. You’ll come straight back here.
                </small>
              </span>
              <Image
                src="/connect-leads/facebook.svg"
                alt=""
                width={20}
                height={20}
                unoptimized
              />
            </a>
          ) : (
            <p className={styles.notice}>
              Meta Lead Ads is unavailable in this workspace.
            </p>
          )}
          <details className={styles.help}>
            <summary>Don’t see your Page?</summary>
            <p>
              Sign in with the Facebook account that manages the Page and select
              it when Facebook asks.
            </p>
          </details>
        </section>
        <section>
          <div className={styles.sectionHead}>
            <h2>Already connected</h2>
            <span>{amount(live.length, "Page")}</span>
          </div>
          <div className={styles.panel}>
            {live.map((page) => (
              <button
                className={styles.addedRow}
                type="button"
                onClick={() => pick(page.page_id)}
                aria-pressed={picked === page.page_id}
                key={page.page_id}
              >
                <PageAvatar page={page} size={40} />
                <span className={styles.addedWords}>
                  <b>
                    {page.name}{" "}
                    <span className={styles.good}>
                      <span className={styles.liveDot} />
                      Live
                    </span>
                  </b>
                  <span>
                    <Building2 size={13} />
                    {page.form_count === null
                      ? "Form count available after opening the Page"
                      : `${page.forms_sending} of ${page.form_count} forms send leads`}
                  </span>
                  <span>
                    <User size={13} />
                    Added{page.picked_by ? ` by ${page.picked_by}` : ""}
                    {page.picked_at ? ` · ${dateText(page.picked_at)}` : ""}
                  </span>
                  <span>
                    <Clock size={13} />
                    {page.last_lead_at
                      ? `Last lead ${recent(page.last_lead_at)}`
                      : "No lead yet"}
                  </span>
                </span>
                <ChevronRight size={17} />
              </button>
            ))}
            {!live.length && (
              <p className={styles.panelText}>
                No Pages are sending leads yet.
              </p>
            )}
            <details className={styles.hiddenLine}>
              <summary>
                <Lock size={14} aria-hidden="true" />
                <span>
                  {catalogue.hidden
                    ? `${amount(catalogue.hidden, "Page")} from other businesses ${catalogue.hidden === 1 ? "is" : "are"} hidden.`
                    : "Pages from other businesses are hidden."}
                </span>
                <b>Why?</b>
              </summary>
              <p>
                Only Pages connected in this workspace or shared during this
                setup appear here.
              </p>
            </details>
          </div>
        </section>
      </div>
    </>
  );
}
