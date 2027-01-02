"use client";

import { useSelectedLayoutSegments } from "next/navigation";
import type { ReactNode } from "react";

import { PlayMoveCard } from "../apps/play-move-card";
import { AcquisitionShell } from "../acquisition-shell";
import { useWorkspaceAccess } from "../workspace-access";
import { SettingsShell } from "./settings-shell";

/** Settings sit in the app frame, with the account entry lit. */
export default function SettingsLayout({ children }: { children: ReactNode }) {
  const access = useWorkspaceAccess();
  // What the router drew: a phone opens the other screens over it by itself.
  const routePath = ["/settings", ...useSelectedLayoutSegments()].join("/");
  return (
    <AcquisitionShell
      authenticated={access?.authenticated === true}
      homeHref="/"
      active="account"
      pageName="Settings"
      mobileFit={false}
    >
      {access?.authenticated === true && access.confirmed !== false && (
        <PlayMoveCard />
      )}
      <SettingsShell routePath={routePath}>{children}</SettingsShell>
    </AcquisitionShell>
  );
}
