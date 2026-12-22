"use client";

/**
 * The browser's tab says which page it holds: "Leads · Sales XRay". Every page
 * had the same words there, so three open tabs, and the list behind a
 * computer's Back arrow, read alike (22 Dec 2026). Never a person's name: the
 * browser keeps these words.
 */
import { useEffect } from "react";

const APP = "Sales XRay";

/** `name` null leaves the page's own words (a visitor's pages). */
export function useTabName(name: string | null) {
  useEffect(() => {
    if (!name) return;
    const own = document.title;
    const title = name === APP ? APP : `${name} · ${APP}`;
    const write = () => {
      if (document.title !== title) document.title = title;
    };
    write();
    // The framework writes a page's words again once its head has arrived.
    const watch = new MutationObserver(write);
    watch.observe(document.head, {
      childList: true,
      characterData: true,
      subtree: true,
    });
    return () => {
      watch.disconnect();
      document.title = own;
    };
  }, [name]);
}
