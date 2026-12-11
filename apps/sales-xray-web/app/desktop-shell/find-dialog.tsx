"use client";

import { useLayoutEffect, useRef, type ReactNode } from "react";

export function FindDialog({
  label,
  className,
  close,
  children,
}: {
  label: string;
  className: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    dialog.showModal();
    dialog.querySelector<HTMLElement>("[data-find-focus]")?.focus();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className={className}
      aria-label={label}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onClick={(event) => {
        const dialog = event.currentTarget;
        if (event.target !== dialog) return;
        const { top, bottom, left, right } = dialog.getBoundingClientRect();
        if (
          event.clientY < top ||
          event.clientY > bottom ||
          event.clientX < left ||
          event.clientX > right
        )
          close();
      }}
    >
      {children}
    </dialog>
  );
}
