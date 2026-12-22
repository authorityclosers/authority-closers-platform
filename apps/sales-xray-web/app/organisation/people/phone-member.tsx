"use client";

/**
 * A person in Settings › Team on a phone: their face, name and role, how many
 * leads they hold (or that they are away), whether their phone records, and
 * everything else one tap away in ⋯ (owner, 18 Dec 2026: "same rows, same
 * columns"). It was 184 px a person; now 60.
 */
import { Ellipsis, Smartphone } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import { displayName } from "../../display-name";
import { SlideText } from "../../report-library/call-parts";
import { Address } from "../../ui/address";
import styles from "./phone-member.module.css";

export function PhoneMember({
  face,
  name,
  href,
  you = false,
  sub,
  away = false,
  phone,
  invited = false,
  disabled = false,
  onMore,
}: {
  face: ReactNode;
  name: string;
  href?: string;
  you?: boolean;
  sub: string;
  /** On leave, or leave is booked. */
  away?: boolean;
  /** Their phone in plain words, for readers; the icon's colour says it. */
  phone?: { label: string; tone?: string } | null;
  invited?: boolean;
  disabled?: boolean;
  onMore?: () => void;
}) {
  const words = (
    <>
      {name.includes("@") ? (
        // An invite: the email stands in for the name until they join.
        <Address value={name} />
      ) : (
        // The whole name, as on Sellers' phones: a long one slides to its end.
        <SlideText>{displayName(name)}</SlideText>
      )}
      {you ? <small>(you)</small> : null}
    </>
  );
  return (
    <div
      className={styles.row}
      role="row"
      data-invited={invited ? "" : undefined}
      data-you={you ? "" : undefined}
    >
      {face}
      <div role="cell" className={styles.text}>
        {href ? (
          <Link
            data-sx-feature="org_people_member_open_person"
            href={href}
            prefetch={false}
            className={styles.name}
          >
            {words}
          </Link>
        ) : (
          <span className={styles.name}>{words}</span>
        )}
        <span className={styles.sub} data-tone={away ? "away" : undefined}>
          {sub}
        </span>
      </div>
      {phone ? (
        <span
          role="cell"
          className={styles.phone}
          data-tone={phone.tone}
          aria-label={phone.label}
          title={phone.label}
        >
          <Smartphone size={17} aria-hidden="true" />
        </span>
      ) : null}
      {onMore ? (
        <button
          data-sx-feature="org_people_member_more_actions"
          type="button"
          className={styles.more}
          aria-label={`More actions for ${name}`}
          aria-haspopup="dialog"
          disabled={disabled}
          onClick={onMore}
        >
          <Ellipsis size={20} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}
