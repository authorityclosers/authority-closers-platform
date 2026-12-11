"use client";

import { Suspense } from "react";
import { OlderRoute } from "../../shell/calm/older/older-list";
import { useDesktopUi } from "../../shell/calm/desktop-ui";
import { OnlyCalm } from "../../shell/calm/older/only-calm";

export default function Page() {
  const calm = useDesktopUi();
  return (
    <Suspense>
      <OnlyCalm calm={calm} back="/leads">
        <OlderRoute />
      </OnlyCalm>
    </Suspense>
  );
}
