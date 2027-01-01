"use client";

/**
 * One thing to set up on Home's plate (home-rail.tsx): what the company sells,
 * today's question for Founders Brain, what the AI should answer, a face. Only
 * the first of them that is still open is there.
 */
import Link from "next/link";
import {
  useCallback,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import { useFaceAsk } from "../people/choose-face-once";
import { indiaClock } from "./hero-order";
import styles from "./setup-step.module.css";

/** The picture of what a company sells, in the colours of the page. */
export const SellPicture = () => <i className={styles.stepPicture} />;

type Press = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children">;

/** One question or step: its picture, the words, one thing to press, and a
 *  quiet "Later". The next one has its place once this is done or put off. */
export function SetupStep({
  sign,
  title,
  note = null,
  go,
  mark = null,
  href,
  press,
  feature,
  later,
  label = "To set up",
}: {
  label?: string;
  sign: ReactNode;
  title: string;
  note?: string | null;
  /** What the button says. */
  go: string;
  mark?: ReactNode;
  /** Where it leads; or `press`, what it does here. */
  href?: string;
  press?: Press;
  feature: string;
  later?: (() => void) | null;
}) {
  const words = (
    <>
      {mark}
      <span>{go}</span>
    </>
  );
  return (
    <section className={styles.step} aria-label={label}>
      <span className={styles.stepSign} aria-hidden="true">
        {sign}
      </span>
      <div className={styles.stepWords}>
        <h2>{title}</h2>
        {note ? <p>{note}</p> : null}
      </div>
      <div className={styles.stepPress}>
        {href ? (
          <Link
            className={styles.stepGo}
            href={href}
            prefetch={false}
            data-sx-feature={`${feature}_open`}
          >
            {words}
          </Link>
        ) : (
          <button
            type="button"
            className={styles.stepGo}
            data-sx-feature={`${feature}_open`}
            {...press}
          >
            {words}
          </button>
        )}
        {later ? (
          <button
            type="button"
            className={styles.stepLater}
            data-sx-feature={`${feature}_later`}
            onClick={later}
          >
            Later
          </button>
        ) : null}
      </div>
    </section>
  );
}

/** Kept on this device until tomorrow in India: "Later" for a daily question. */
export function usePutOffToday(name: string): [boolean, () => void] {
  const key = `sx:home-later:${name}`;
  const [off, setOff] = useState(() => {
    try {
      return (
        typeof window !== "undefined" &&
        window.localStorage.getItem(key) === indiaClock(Date.now()).key
      );
    } catch {
      return false;
    }
  });
  const put = useCallback(() => {
    setOff(true);
    try {
      window.localStorage.setItem(key, indiaClock(Date.now()).key);
    } catch {
      // Not kept: it asks again next time.
    }
  }, [key]);
  return [off, put];
}

/** Your own face: three of them, and all of them behind the button. */
export function FaceStep() {
  const { asks, faces, choose, later, sheet } = useFaceAsk();
  return (
    <>
      {asks ? (
        <SetupStep
          sign={
            <span className={styles.stepFaces}>
              {faces.slice(0, 3).map((face) => (
                // eslint-disable-next-line @next/next/no-img-element -- Small, session-bound pictures, already sized.
                <img key={face.key} src={face.url} alt="" />
              ))}
            </span>
          }
          title="Choose your face"
          go="Choose"
          press={{ onClick: choose, "aria-haspopup": "dialog" }}
          feature="home_choose_face"
          later={later}
        />
      ) : null}
      {/* On the page's body: closed, it is nothing on the plate. */}
      {typeof document === "undefined"
        ? null
        : createPortal(sheet, document.body)}
    </>
  );
}
