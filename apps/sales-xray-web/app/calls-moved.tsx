"use client";

/**
 * The older addresses of Calls, /calls and /analysis: they lead to today's
 * page with whatever was asked of them. A server sends people on before this
 * page is drawn (next.config.ts); the phone app's own copy of the pages has no
 * server in between, so it goes on from here.
 */
import { useEffect } from "react";

import { CALLS_PATH } from "./analysis-routes";
import CallsLoading from "./calls/loading";
import { useAppRouter } from "./shell/app-router";

export function CallsMoved() {
  const router = useAppRouter();
  useEffect(() => {
    const { search, hash } = window.location;
    const today = `${CALLS_PATH}${search}${hash}`;
    if (router) router.replace(today);
    else window.location.replace(today);
  }, [router]);
  return <CallsLoading />;
}
