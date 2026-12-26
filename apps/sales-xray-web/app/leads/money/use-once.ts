"use client";

import { useRef } from "react";

import { MoneyError, newCommand } from "./money-client";

/**
 * One try's own mark, kept while nobody knows whether it was done: the answer
 * lost on a bad line, then the same tap again, is the same request and is done
 * once. Another amount, day or name is another request, and so is a new try
 * after the server said no.
 */
export function useOnce() {
  const last = useRef<{ said: string; command: string } | null>(null);
  return {
    mark(...what: unknown[]): string {
      const said = JSON.stringify(what);
      if (last.current?.said !== said)
        last.current = { said, command: newCommand() };
      return last.current.command;
    },
    failed(error: unknown) {
      if (
        error instanceof MoneyError &&
        error.status >= 400 &&
        error.status < 500
      )
        last.current = null;
    },
    done() {
      last.current = null;
    },
  };
}
