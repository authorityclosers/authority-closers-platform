import Image from "next/image";
import Link from "next/link";
import { ArrowLeft, ArrowRight, Check, X } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { useBackClose } from "@ac/ui/kit/back-close";
import { stepHref, type Step } from "./data";
import styles from "./wizard.module.css";

export function Marks({ size = 18 }: { size?: number }) {
  return (
    <span className={styles.marks}>
      <Image
        src="/connect-leads/facebook.svg"
        alt="Facebook"
        width={size}
        height={size}
        unoptimized
      />
      <Image
        src="/connect-leads/instagram.svg"
        alt="Instagram"
        width={size}
        height={size}
        unoptimized
      />
    </span>
  );
}

export function Footer({
  children,
  label,
  to,
  onNext,
  disabled,
}: {
  children?: ReactNode;
  label: string;
  to?: string;
  onNext?: () => void;
  disabled?: boolean;
}) {
  return (
    <footer className={styles.footer}>
      <div className={styles.footerInner}>
        <div className={styles.footerText}>{children}</div>
        {to && !disabled ? (
          <Link className={styles.primary} href={to}>
            {label}
            <ArrowRight size={16} />
          </Link>
        ) : (
          <button
            type="button"
            className={styles.primary}
            disabled={disabled}
            onClick={onNext}
          >
            {label}
            <ArrowRight size={16} />
          </button>
        )}
      </div>
    </footer>
  );
}

export function Frame({
  step,
  close,
  back,
  footer,
  children,
  busy,
}: {
  step: Step;
  close: string;
  back?: Step;
  footer?: ReactNode;
  children: ReactNode;
  busy?: boolean;
}) {
  const exit = useRef<HTMLDialogElement>(null);
  const [exitOpen, setExitOpen] = useState(false);
  useBackClose(exitOpen, () => exit.current?.close());
  const unfinished = step === "page" || step === "forms" || step === "review";
  const closeText = unfinished ? "Save and finish later" : "Close";
  const steps = ["Page", "Forms", "Review", "Done"];
  const current = ["page", "forms", "review", "done"].indexOf(step);
  return (
    <main className={styles.screen}>
      <header className={styles.top}>
        <div className={styles.topLeft}>
          <span className={styles.brand}>
            <Image src="/icons/icon-192.png" alt="" width={24} height={24} />
            Connect leads
          </span>
          {current >= 0 && (
            <small className={styles.mobileStep} aria-hidden="true">
              {step === "done"
                ? "All steps done"
                : `Step ${current + 1} of ${steps.length} · ${steps[current]}`}
            </small>
          )}
          {back && !busy && (
            <Link
              className={styles.back}
              href={stepHref(back)}
              aria-label="Back"
            >
              <ArrowLeft size={16} />
              <span>Back</span>
            </Link>
          )}
        </div>
        {current >= 0 && (
          <ol className={styles.track} aria-label="Setup progress">
            {steps.map((label, index) => (
              <li
                key={label}
                data-state={
                  index < current || step === "done"
                    ? "done"
                    : index === current
                      ? "current"
                      : "later"
                }
                aria-current={index === current ? "step" : undefined}
              >
                <span className={styles.stepDot}>
                  {(index < current || step === "done") && (
                    <Check size={11} strokeWidth={3} />
                  )}
                  {index > current && (
                    <small aria-hidden="true">{index + 1}</small>
                  )}
                </span>
                <span className={styles.stepName}>{label}</span>
              </li>
            ))}
          </ol>
        )}
        {!busy && (
          <Link
            className={styles.close}
            href={close}
            aria-label={closeText}
            onClick={(event) => {
              if (
                unfinished &&
                window.matchMedia("(max-width: 899px)").matches &&
                exit.current?.showModal
              ) {
                event.preventDefault();
                exit.current.showModal();
                setExitOpen(true);
              }
            }}
          >
            <span className={styles.closeLabel}>{closeText}</span>
            <X size={16} />
          </Link>
        )}
      </header>
      <section className={styles.scroll} key={step} aria-busy={busy}>
        <div className={styles.stage} data-step={step}>
          {children}
        </div>
      </section>
      {footer}
      <dialog
        ref={exit}
        className={styles.exitDialog}
        aria-label="Save and finish later"
        onClose={() => setExitOpen(false)}
        onPointerDown={(event) => {
          if (event.target === event.currentTarget) exit.current?.close();
        }}
      >
        <h2>Save and finish later?</h2>
        <p className={styles.helper}>
          Your choices will be here when you come back on this device.
        </p>
        <div className={styles.testActions}>
          <button
            type="button"
            className={styles.secondary}
            onClick={() => exit.current?.close()}
          >
            Keep setting up
          </button>
          <Link
            className={styles.primary}
            href={close}
            onClick={() => exit.current?.close()}
          >
            Save and finish later
          </Link>
        </div>
      </dialog>
    </main>
  );
}
