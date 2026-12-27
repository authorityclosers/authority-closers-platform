"use client";

import { useEffect, useRef } from "react";

/** Whether this step is still on screen: a slow answer may come after it was
 *  closed, and then closes nothing that was opened since. */
export function useHere() {
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  return here;
}
