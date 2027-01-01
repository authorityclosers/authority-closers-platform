/**
 * Screens one step inside a section, each with an address of its own: an app
 * in Connected apps is /settings/apps/<slug>. On a phone it slides in over the
 * list and back again like every Settings screen (settings-stack.tsx), with
 * its own name at the top.
 *
 * An app's own parts go one step further (/settings/apps/whatsapp/templates):
 * the slug holds both steps and Back goes to the app.
 *
 * To add one: its line here and its drawing under its section in sections.tsx
 * (SettingsSectionView's `screen`). A reload or a shared link opens it through
 * app/settings/[section]/[...screen]/page.tsx.
 */
import type { SettingsSectionId } from "./settings-sections";

export type SubScreen = {
  section: SettingsSectionId;
  /** "whatsapp", or "whatsapp/templates" inside it. */
  slug: string;
  /** Its name at the top. */
  title: string;
};

const apps = (
  slug: string,
  title: string,
  parts: Record<string, string> = {},
): SubScreen[] => [
  { section: "apps", slug, title },
  ...Object.entries(parts).map(([part, name]) => ({
    section: "apps" as const,
    slug: `${slug}/${part}`,
    title: name,
  })),
];

const CHAT_PARTS = {
  replies: "Automatic replies",
  comments: "Comments to messages",
  test: "Send a test",
};

export const SUB_SCREENS: readonly SubScreen[] = [
  ...apps("whatsapp", "WhatsApp", {
    connect: "Connect WhatsApp",
    replies: "Automatic replies",
    things: "Things to send",
    templates: "Message templates",
    "new-template": "New message",
    test: "Send a test",
    sending: "Who can get messages",
    limit: "Monthly limit",
    missed: "No first message",
    "not-leads": "Not leads",
  }),
  ...apps("lead-ads", "Lead ads", { test: "Send a test" }),
  ...apps("messenger", "Messenger", CHAT_PARTS),
  ...apps("instagram", "Instagram", CHAT_PARTS),
  ...apps("google-ads", "Google Ads", { test: "Send a test" }),
  ...apps("websites", "Websites and sheets", { test: "Send a test" }),
  ...apps("phone-calls", "Phone calls", { test: "Send a test" }),
  ...apps("razorpay", "Razorpay"),
  { section: "selling", slug: "number", title: "Company number" },
  // Teaching the AI (ai-training/): the first five lie over the whole app.
  { section: "ai-replies", slug: "train", title: "Teach the AI" },
  { section: "ai-replies", slug: "things", title: "Things to send" },
  { section: "ai-replies", slug: "try", title: "Try it" },
  { section: "ai-replies", slug: "asked", title: "New questions" },
  { section: "ai-replies", slug: "practice", title: "Training chat" },
  { section: "ai-replies", slug: "uses", title: "What the AI may use" },
  { section: "ai-replies", slug: "details", title: "All details" },
];

/** The screen inside a section at this address; null for a section itself. */
export function subScreenAt(
  path: string | null,
  screens: readonly SubScreen[] = SUB_SCREENS,
): SubScreen | null {
  // An address may end in a slash (the static preview's do).
  const [, root, section, ...steps] = (path ?? "")
    .replace(/\/$/, "")
    .split("/");
  const slug = steps.join("/");
  if (root !== "settings" || !slug) return null;
  return (
    screens.find((item) => item.section === section && item.slug === slug) ??
    null
  );
}
