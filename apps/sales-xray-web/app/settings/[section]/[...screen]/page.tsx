import { redirect } from "next/navigation";

import { SettingsSectionView } from "../../sections";
import { isSettingsSection, settingsPath } from "../../settings-sections";
import { SUB_SCREENS, subScreenAt } from "../../settings-subscreens";

/** Every screen inside a section, so the static preview can build the page. */
export function generateStaticParams() {
  return SUB_SCREENS.map(({ section, slug }) => ({
    section,
    screen: slug.split("/"),
  }));
}

/**
 * A screen inside a section, by its address (/settings/apps/whatsapp). One
 * that is not there any more opens the section it was in.
 */
export default async function SettingsInsidePage({
  params,
}: {
  params: Promise<{ section: string; screen: string[] }>;
}) {
  const { section, screen } = await params;
  const slug = screen.join("/");
  if (
    !isSettingsSection(section) ||
    !subScreenAt(`/settings/${section}/${slug}`)
  )
    redirect(settingsPath(section));
  return <SettingsSectionView id={section} screen={slug} />;
}
