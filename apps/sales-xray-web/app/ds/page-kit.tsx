// Ported from Vitals OS (Vitals Technology Pvt Ltd) ui-shell/kit, eb359fae4, for Authority Closers Sales X-Ray under the owner's instruction of 11 Dec 2026.
import Link from "next/link";
import { ChevronLeft, ChevronRight, type LucideIcon } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";

import styles from "./page-kit.module.css";

export type WorkTone = "done" | "info" | "action" | "waiting" | "problem";
export const PRIMARY = { "data-primary": "" } as const;

export type PageAction = { label: string } & (
  | { href: string; onClick?: never }
  | { href?: never; onClick: () => void }
);

function Action({
  action,
  primary,
}: {
  action: PageAction;
  primary?: boolean;
}) {
  const marker = primary ? PRIMARY : {};
  const className = primary ? styles.primary : styles.button;
  return action.href ? (
    <Link className={className} href={action.href} {...marker}>
      {action.label}
    </Link>
  ) : (
    <button
      type="button"
      className={className}
      onClick={action.onClick}
      {...marker}
    >
      {action.label}
    </button>
  );
}

export function CalmPage({ children }: { children: ReactNode }) {
  return (
    <div className={styles.page} data-calm-page="">
      {children}
    </div>
  );
}

export function PageHeader({
  eyebrow,
  title,
  lede,
  back,
  actions,
  primary,
  stats,
}: {
  eyebrow?: ReactNode;
  title: string;
  lede?: ReactNode;
  back?: { href: string; label: string };
  actions?: ReactNode;
  primary?: PageAction;
  stats?: ReactNode;
}) {
  return (
    <header className={styles.head} data-stats={stats ? "" : undefined}>
      <div className={styles.headText}>
        {back ? (
          <Link className={styles.back} href={back.href}>
            <ChevronLeft size={16} aria-hidden="true" />
            {back.label}
          </Link>
        ) : null}
        {eyebrow ? <p className={styles.eyebrow}>{eyebrow}</p> : null}
        <h1 className={styles.title}>{title}</h1>
        {lede ? <p className={styles.lede}>{lede}</p> : null}
        {actions || primary ? (
          <div className={styles.headActions}>
            {actions}
            {primary ? <Action action={primary} primary /> : null}
          </div>
        ) : null}
      </div>
      {stats}
    </header>
  );
}

export function StatTiles({
  label = "At a glance",
  children,
  count,
}: {
  label?: string;
  children: ReactNode;
  count: number;
}) {
  return (
    <dl
      aria-label={label}
      className={styles.stats}
      style={{ "--calm-stat-count": Math.max(1, count) } as CSSProperties}
    >
      {children}
    </dl>
  );
}

export function StatTile({
  label,
  value,
  tone,
  href,
}: {
  label: string;
  value: ReactNode;
  tone?: WorkTone;
  href?: string;
}) {
  return (
    <div
      className={`${styles.stat} ${styles.tone}`}
      data-tone={tone}
      data-link={href ? "" : undefined}
    >
      <dt>
        {href ? (
          <Link href={href} className={styles.statLink}>
            {label}
          </Link>
        ) : (
          label
        )}
      </dt>
      <dd>{value}</dd>
    </div>
  );
}

export type Chip = {
  key: string;
  label: ReactNode;
  count?: number;
  tone?: WorkTone;
  title?: string;
} & ({ href: string; onClick?: never } | { href?: never; onClick: () => void });

export function ChipFilter({
  label,
  items,
  current,
}: {
  label: string;
  items: readonly Chip[];
  current?: string | readonly string[];
}) {
  const selected = (key: string) =>
    typeof current === "string"
      ? current === key
      : Boolean(current?.includes(key));
  const Tag = items.length && items.every((chip) => chip.href) ? "nav" : "div";
  return (
    <Tag
      className={styles.chips}
      aria-label={label}
      role={Tag === "div" ? "group" : undefined}
      data-chip-filter=""
    >
      {items.map((chip) => {
        const content = (
          <>
            {chip.label}
            {chip.count === undefined ? null : (
              <span className={styles.chipCount}>
                {chip.count > 99 ? "99+" : chip.count}
              </span>
            )}
          </>
        );
        return chip.href ? (
          <Link
            key={chip.key}
            className={`${styles.chip} ${styles.tone}`}
            href={chip.href}
            data-tone={chip.tone}
            aria-current={selected(chip.key) ? "page" : undefined}
            title={chip.title}
            scroll={false}
          >
            {content}
          </Link>
        ) : (
          <button
            key={chip.key}
            type="button"
            className={`${styles.chip} ${styles.tone}`}
            data-tone={chip.tone}
            aria-pressed={selected(chip.key)}
            onClick={chip.onClick}
            title={chip.title}
          >
            {content}
          </button>
        );
      })}
    </Tag>
  );
}

export function CalmGrid({
  children,
  rail,
  railLabel,
}: {
  children: ReactNode;
  rail?: ReactNode;
  railLabel?: string;
}) {
  return (
    <div className={styles.grid} data-rail={rail ? "" : undefined}>
      <div className={styles.main}>{children}</div>
      {rail ? (
        <aside className={styles.rail} aria-label={railLabel}>
          {rail}
        </aside>
      ) : null}
    </div>
  );
}

export function SectionHeader({
  icon: Icon,
  title,
  note,
  tone,
  as: Tag = "h2",
}: {
  icon?: LucideIcon;
  title: ReactNode;
  note?: ReactNode;
  tone?: WorkTone;
  as?: "h2" | "h3";
}) {
  return (
    <Tag className={`${styles.sectionHead} ${styles.tone}`} data-tone={tone}>
      {Icon ? <Icon size={16} aria-hidden="true" /> : null}
      {title}
      {note != null ? <small>{note}</small> : null}
    </Tag>
  );
}

export function Card({
  children,
  label,
}: {
  children: ReactNode;
  label?: string;
}) {
  return (
    <section className={styles.card} aria-label={label}>
      {children}
    </section>
  );
}

export type Pick = {
  key: string;
  title: string;
  detail?: ReactNode;
  tone?: WorkTone;
} & ({ href: string; onClick?: never } | { href?: never; onClick: () => void });

export function StartWith({
  picks,
  title = "Start with",
  icon,
}: {
  picks: readonly Pick[];
  title?: string;
  icon?: LucideIcon;
}) {
  if (!picks.length) return null;
  return (
    <Card label={title}>
      <SectionHeader title={title} icon={icon} />
      <ol className={styles.picks} data-start-with="">
        {picks.map((pick, index) => {
          const content = (
            <>
              <b>{pick.title}</b>
              {pick.detail ? <small>{pick.detail}</small> : null}
              <ChevronRight
                size={16}
                className={styles.pickGo}
                aria-hidden="true"
              />
            </>
          );
          return (
            <li key={pick.key} className={styles.tone} data-tone={pick.tone}>
              <span className={styles.pickNo} aria-hidden="true">
                {index + 1}
              </span>
              {pick.href ? (
                <Link href={pick.href} className={styles.pickOpen}>
                  {content}
                </Link>
              ) : (
                <button
                  type="button"
                  className={styles.pickOpen}
                  onClick={pick.onClick}
                >
                  {content}
                </button>
              )}
            </li>
          );
        })}
      </ol>
    </Card>
  );
}

export function ToneChip({
  children,
  tone,
}: {
  children: ReactNode;
  tone: WorkTone;
}) {
  return (
    <span className={`${styles.toneChip} ${styles.tone}`} data-tone={tone}>
      {children}
    </span>
  );
}

export function StripeRow({
  title,
  text,
  icon: Icon,
  tone,
  href,
  onClick,
  end,
  badge,
  current,
}: {
  title: ReactNode;
  text?: ReactNode;
  icon?: LucideIcon;
  tone?: WorkTone;
  href?: string;
  onClick?: () => void;
  end?: ReactNode;
  badge?: { label: ReactNode; tone: WorkTone };
  current?: boolean;
}) {
  const inner = (
    <>
      {Icon ? (
        <span className={styles.stripeIcon} aria-hidden="true">
          <Icon size={18} />
        </span>
      ) : (
        <span />
      )}
      <span className={styles.stripeText}>
        <b>{title}</b>
        {text ? <small>{text}</small> : null}
        {badge ? <ToneChip tone={badge.tone}>{badge.label}</ToneChip> : null}
      </span>
      <span className={styles.stripeEnd}>
        {end}
        {href || onClick ? <ChevronRight size={16} aria-hidden="true" /> : null}
      </span>
    </>
  );
  const className = `${styles.stripe} ${styles.tone}`;
  if (href)
    return (
      <Link
        className={className}
        href={href}
        data-tone={tone}
        aria-current={current ? "page" : undefined}
        data-stripe-row=""
      >
        {inner}
      </Link>
    );
  if (onClick)
    return (
      <button
        type="button"
        className={className}
        onClick={onClick}
        data-tone={tone}
        data-stripe-row=""
      >
        {inner}
      </button>
    );
  return (
    <div className={className} data-tone={tone} data-stripe-row="">
      {inner}
    </div>
  );
}

export function StripeList({
  children,
  columns,
  label,
}: {
  children: ReactNode;
  columns?: 1 | 2;
  label?: string;
}) {
  return (
    <div
      className={styles.stripeList}
      data-columns={columns}
      role={label ? "group" : undefined}
      aria-label={label}
    >
      {children}
    </div>
  );
}

export function EmptyState({
  icon: Icon,
  title,
  text,
  action,
  tone,
}: {
  icon: LucideIcon;
  title: string;
  text?: ReactNode;
  action?: PageAction;
  tone?: WorkTone;
}) {
  return (
    <div
      className={`${styles.empty} ${styles.tone}`}
      data-tone={tone}
      data-empty-state=""
    >
      <Icon size={22} aria-hidden="true" />
      <b>{title}</b>
      {text ? <span>{text}</span> : null}
      {action ? <Action action={action} /> : null}
    </div>
  );
}

export function Notice({
  tone = "info",
  title,
  children,
}: {
  tone?: WorkTone;
  title: string;
  children?: ReactNode;
}) {
  return (
    <section
      className={`${styles.notice} ${styles.tone}`}
      data-tone={tone}
      aria-label={title}
    >
      <b>{title}</b>
      {children}
    </section>
  );
}

export function Facts({ items }: { items: readonly [string, ReactNode][] }) {
  return (
    <dl className={styles.facts}>
      {items.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Quiet({ children }: { children: ReactNode }) {
  return <p className={styles.quiet}>{children}</p>;
}

export function RailLinks({
  links,
}: {
  links: readonly { href: string; label: string }[];
}) {
  return (
    <ul className={styles.railLinks}>
      {links.map((link) => (
        <li key={link.href}>
          <Link href={link.href}>{link.label}</Link>
        </li>
      ))}
    </ul>
  );
}
