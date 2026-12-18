"use client";

/**
 * An email or a web address inside a row (house rule): it breaks after the "@",
 * or between the parts of a web address, never inside a word and never with
 * "...". On a phone a part that is still longer than its line slides to its end
 * and back, as long names do (SlideText); with reduced motion it wraps, at a
 * dot or a dash first.
 */
import { Fragment, useMemo, type ReactNode } from "react";

import { SlideText } from "../report-library/call-parts";
import styles from "./address.module.css";

/** Where an address may break: "name@" + "host", "https://" + "host/" + "path". */
export function addressParts(value: string): string[] {
  const at = value.indexOf("@");
  if (at > 0 && !value.includes("://"))
    return [value.slice(0, at + 1), value.slice(at + 1)].filter(Boolean);
  return value.match(/^[a-z]+:\/\/|[^/?&]+[/?&]*|[/?&]+/gi) ?? [value];
}

/** The same words, with a place to break after each dot and dash. */
function softly(part: string): ReactNode {
  const pieces = part.match(/[^._-]*[._-]+|[^._-]+$/g) ?? [part];
  return pieces.map((piece, index) => (
    <Fragment key={index}>
      {index ? <wbr /> : null}
      {piece}
    </Fragment>
  ));
}

export function Address({ value }: { value: string }) {
  const parts = useMemo(
    () => addressParts(value).map((part) => ({ part, words: softly(part) })),
    [value],
  );
  return (
    <span className={styles.address} translate="no">
      {parts.map(({ part, words }, index) => (
        <Fragment key={`${index}:${part}`}>
          {index ? <wbr /> : null}
          <span className={styles.part}>
            <SlideText>{words}</SlideText>
          </span>
        </Fragment>
      ))}
    </span>
  );
}

/** A name, or the email that stands in for one. */
export function NameOrAddress({ value }: { value: string }) {
  return value.includes("@") ? <Address value={value} /> : <>{value}</>;
}
