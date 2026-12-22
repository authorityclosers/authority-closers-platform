import { redirect } from "next/navigation";

import {
  isSettingsSection,
  SETTINGS_SECTIONS,
  settingsPath,
} from "../settings-sections";
import { SettingsSectionView } from "../sections";

/** Every section address, so the static preview (output: "export") can build the page. */
export function generateStaticParams() {
  return SETTINGS_SECTIONS.map((section) => ({ section: section.id }));
}

/**
 * One section of Settings, by its address (/settings/profile, /settings/team,
 * …). The organisation's sections open here too (round-2 board 7, 20 Nov
 * 2026), not in its hub. An old name goes to the screen that holds it now, and
 * a name Settings never had to the list itself.
 */
export default async function SettingsSectionPage({
  params,
}: {
  params: Promise<{ section: string }>;
}) {
  const { section } = await params;
  if (!isSettingsSection(section)) redirect(settingsPath(section));
  return <SettingsSectionView id={section} />;
}
