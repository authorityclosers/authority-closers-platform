/** Where each connected app's own screen is on a phone (app-screens.tsx). */
import type { AppKey } from "./connected-apps-client";

const SLUGS: Partial<Record<AppKey, string>> = {
  meta_leads: "lead-ads",
  whatsapp: "whatsapp",
  messenger: "messenger",
  instagram: "instagram",
  google_ads: "google-ads",
  webhook_sources: "websites",
  phone_calls: "phone-calls",
};

/** AI replies has a section of its own; lead stages opens from its own page. */
export function appHref(app: AppKey): string | null {
  if (app === "ai_replies") return "/settings/ai-replies";
  const slug = SLUGS[app];
  return slug ? `/settings/apps/${slug}` : null;
}

export function appAt(slug: string): AppKey | null {
  const found = Object.entries(SLUGS).find(([, value]) => value === slug);
  return found ? (found[0] as AppKey) : null;
}
