"use client";

import { ArrowLeft, Sparkles, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, type ReactNode } from "react";

import { cameFromTheApp, markStep } from "../shell/step-back";
import styles from "./plans.module.css";

export type PurchaseShellProps = {
  children: ReactNode;
  onClose?: () => void;
  backHref?: string;
};

/**
 * Dedicated purchase shell for /plans.
 * Stripped of app chrome: no app sidebar, no navigation header, no account menu.
 * Just a clean back/close control, minimal brand lockup, and billing receipt link.
 */
export function PurchaseShell({
  children,
  onClose,
  backHref = "/",
}: PurchaseShellProps) {
  const router = useRouter();
  useEffect(() => markStep(), []);

  // Back to the page that opened the plans (Settings, a call), at its place;
  // someone who came from outside goes to `backHref`.
  const handleClose = () => {
    if (onClose) {
      onClose();
    } else if (cameFromTheApp()) {
      window.history.back();
    } else {
      router.push(backHref);
    }
  };

  return (
    <div className={styles.purchaseShell} data-purchase-shell>
      <header className={styles.shellHeader}>
        <div className={styles.shellHeaderLeft}>
          <button
            data-sx-feature="plans_purchase_shell_back_to_sales_x"
            type="button"
            className={styles.shellBackBtn}
            onClick={handleClose}
            aria-label="Back to Sales XRay"
          >
            <ArrowLeft size={16} aria-hidden="true" />
            <span>Back</span>
          </button>
        </div>
        <div className={styles.shellBrand}>
          <Sparkles
            size={16}
            className={styles.shellSparkle}
            aria-hidden="true"
          />
          <span className={styles.shellBrandName}>Sales XRay</span>
        </div>
        <div className={styles.shellHeaderRight}>
          <Link
            data-sx-feature="plans_purchase_shell_billing_receipts"
            className={styles.shellReceiptLink}
            href="/account#billing"
            aria-label="Billing & receipts"
          >
            <span className={styles.receiptLong}>Billing &amp; receipts</span>
            <span className={styles.receiptShort} aria-hidden="true">
              Receipts
            </span>
          </Link>
          <button
            data-sx-feature="plans_purchase_shell_close"
            type="button"
            className={styles.shellCloseBtn}
            onClick={handleClose}
            aria-label="Close"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
      </header>
      <main className={styles.shellBody}>{children}</main>
    </div>
  );
}
