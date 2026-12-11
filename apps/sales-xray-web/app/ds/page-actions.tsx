// Ported from Vitals OS (Vitals Technology Pvt Ltd) ui-shell/kit, eb359fae4, for Authority Closers Sales X-Ray under the owner's instruction of 11 Dec 2026.
"use client";

import type { ReactNode } from "react";

import { notify } from "../notice-center";
import { useDesktopUi } from "../shell/calm/desktop-ui";
import { Button } from "../ui/kit";
import { Sheet } from "../ui/sheet";
import { PRIMARY } from "./page-kit";
import styles from "./page-actions.module.css";

export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel,
  cancelLabel = "Cancel",
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  message: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const desktopNew = useDesktopUi();
  if (!desktopNew) return null;
  return (
    <Sheet
      title={title}
      open={open}
      wide="center"
      onClose={onClose}
      footer={
        <div className={styles.actions}>
          <Button variant="ghost" onClick={onClose}>
            {cancelLabel}
          </Button>
          <Button variant="primary" onClick={onConfirm} {...PRIMARY}>
            {confirmLabel}
          </Button>
        </div>
      }
    >
      <div className={styles.confirmText}>{message}</div>
    </Sheet>
  );
}

export function toastWithUndo({
  id,
  title,
  message,
  undo,
  timeout = 12000,
}: {
  id: string;
  title: string;
  message?: string;
  undo: () => void | Promise<void>;
  timeout?: number;
}) {
  let ran = false;
  notify({
    id,
    tone: "success",
    title,
    message,
    timeout,
    pillAction: true,
    action: {
      label: "Undo",
      icon: "none",
      run: () => {
        if (ran) return;
        ran = true;
        void Promise.resolve()
          .then(undo)
          .catch(() =>
            notify({
              id: `${id}:undo`,
              tone: "error",
              title: "Could not undo the change",
            }),
          );
      },
    },
  });
}
