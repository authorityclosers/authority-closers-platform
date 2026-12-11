"use client";

import type { ReactNode } from "react";

import { AcquisitionShell } from "../acquisition-shell";
import { DesktopSettingsFrame } from "../desktop-shell/settings-frame";
import { useDesktopUi } from "../shell/calm/desktop-ui";
import { useWorkspaceAccess } from "../workspace-access";
import { SettingsShell } from "./settings-shell";

/** Settings sit in the app frame, with the account entry lit. */
export default function SettingsLayout({ children }: { children: ReactNode }) {
  const access = useWorkspaceAccess();
  const desktop = useDesktopUi();
  return (
    <AcquisitionShell
      authenticated={access?.authenticated === true}
      homeHref="/"
      active="account"
      pageName="Settings"
      mobileFit={false}
    >
      {desktop && access?.authenticated === true ? (
        <DesktopSettingsFrame>{children}</DesktopSettingsFrame>
      ) : (
        <SettingsShell>{children}</SettingsShell>
      )}
    </AcquisitionShell>
  );
}
