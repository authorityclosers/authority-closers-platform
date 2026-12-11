"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { AcquisitionShell } from "../acquisition-shell";
import {
  DesktopSettingsFrame,
  desktopSettingsWorkspace,
} from "../desktop-shell/settings-frame";
import { manageNav } from "../desktop-shell/manage-nav";
import { useDesktopUi } from "../shell/calm/desktop-ui";
import { useWorkspaceAccess } from "../workspace-access";

export default function ManagePage() {
  const router = useRouter();
  const desktop = useDesktopUi();
  const access = useWorkspaceAccess();
  const workspace = desktopSettingsWorkspace(access);
  const allowed = desktop && !!workspace && manageNav(workspace).length > 0;
  const pending =
    !access || access.status === "loading" || access.status === "selecting";
  useEffect(() => {
    if (!pending && !allowed) router.replace("/settings");
  }, [allowed, pending, router]);

  return (
    <AcquisitionShell
      authenticated={access?.authenticated === true}
      homeHref="/"
      active="organisation"
      pageName="Manage"
      mobileFit={false}
    >
      {allowed ? (
        <DesktopSettingsFrame />
      ) : (
        <p role="status">Opening settings…</p>
      )}
    </AcquisitionShell>
  );
}
