"use client";

import { Suspense } from "react";

import { AcquisitionShell } from "../../acquisition-shell";
import { useDesktopUi } from "../../shell/calm/desktop-ui";
import { OlderRoute } from "../../shell/calm/older/older-list";
import { OlderSettings } from "../../shell/calm/older/older-settings";
import { FixtureWorkspace } from "../leads/leads-preview";

export function OlderFixture({ settings = false }: { settings?: boolean }) {
  const calm = useDesktopUi();
  if (!calm) return null;
  return (
    <FixtureWorkspace>
      <Suspense>
        {settings ? (
          <AcquisitionShell
            authenticated
            active="account"
            pageName="Keep lists fresh"
          >
            <OlderSettings />
          </AcquisitionShell>
        ) : (
          <OlderRoute />
        )}
      </Suspense>
    </FixtureWorkspace>
  );
}
