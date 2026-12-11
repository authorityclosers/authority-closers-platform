"use client";

import { MoreHorizontal } from "lucide-react";
import type { ReactNode } from "react";
import { Sheet } from "../../ui/sheet";
import { Drawer } from "../../ds/drawer";
import styles from "./person.module.css";

/** Reusable person settings entry point; pickers and confirmations are steps in one sheet. */
export function PersonSettingsMenu({
  name,
  desktop = false,
  open,
  onOpen,
  onClose,
  title = "Person settings",
  children,
  footer,
}: {
  name: string;
  desktop?: boolean;
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  title?: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <>
      <button
        type="button"
        className={styles.iconButton}
        aria-label={`Settings for ${name}`}
        aria-haspopup="dialog"
        onClick={onOpen}
      >
        <MoreHorizontal size={21} aria-hidden />
      </button>
      {desktop ? (
        <Drawer open={open} onClose={onClose} title={title} footer={footer}>
          {children}
        </Drawer>
      ) : (
        <Sheet open={open} onClose={onClose} title={title} footer={footer}>
          {children}
        </Sheet>
      )}
    </>
  );
}
