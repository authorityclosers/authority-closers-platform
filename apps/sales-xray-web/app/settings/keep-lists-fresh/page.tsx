"use client";

import { useDesktopUi } from "../../shell/calm/desktop-ui";
import { OnlyCalm } from "../../shell/calm/older/only-calm";
import { OlderSettings } from "../../shell/calm/older/older-settings";

export default function Page() {
  const calm = useDesktopUi();
  return (
    <OnlyCalm calm={calm} back="/settings">
      <OlderSettings />
    </OnlyCalm>
  );
}
