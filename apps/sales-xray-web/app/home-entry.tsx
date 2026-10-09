"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

import { LandingPage } from "./landing-page";
import { parseWorkspaceChoices } from "./standalone-studio";

/** The public page stays available while the server confirms an account session. */
export function HomeEntry() {
  const router = useRouter();

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      const response = await fetch("/v1/me/workspaces", {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        headers: { accept: "application/json" },
        signal: controller.signal,
      });
      if (!response.ok) return;
      const identity = parseWorkspaceChoices(await response.json());
      if (identity && !controller.signal.aborted) router.replace("/dashboard");
    })().catch(() => {
      // A failed identity read never grants access or blocks a public page.
    });
    return () => controller.abort();
  }, [router]);

  return <LandingPage />;
}
