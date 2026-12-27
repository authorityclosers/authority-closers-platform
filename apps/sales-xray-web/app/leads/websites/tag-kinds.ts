/**
 * The tags a website can carry: each one's name, mark, where its ID sits in the saved
 * settings, the shape of that ID, and how to find it in whatever someone pastes.
 */

import type { SiteTags, TagKind } from "./websites-client";

export type Field = keyof SiteTags;

export type TagInfo = {
  kind: TagKind;
  field: Field;
  name: string;
  /** On its tile, where two short words fit. */
  short: string;
  /** Its mark: a colour logo of ours by key, else a one-colour one from public/brands. */
  mark: { key?: string; logo?: boolean; slug: string | null; hex: string };
  placeholder: string;
  /** One line under the box: where the ID is, or what the tag does. */
  where: string;
  shape: RegExp;
  wrong: string;
  /** The ID inside a pasted code. */
  inside: RegExp;
  /** Its IDs are only digits: the phone shows the number pad. */
  digits?: true;
  /** A second box: what a lead is counted under. */
  more?: {
    field: Field;
    name: string;
    placeholder: string;
    shape: RegExp;
    wrong: string;
    without: string;
  };
};

export const TAGS: readonly TagInfo[] = [
  {
    kind: "gtm",
    field: "google_tag_manager",
    name: "Google Tag Manager",
    short: "Tag Manager",
    mark: { slug: "googletagmanager", hex: "246FDB" },
    placeholder: "GTM-AB12CD3",
    where:
      "To count leads, make a trigger in Tag Manager for the event sales_xray_lead.",
    shape: /^GTM-[A-Z0-9]{4,12}$/i,
    wrong: "Only the ID, like GTM-AB12CD3.",
    inside: /\b(GTM-[A-Z0-9]{4,12})\b/i,
  },
  {
    kind: "meta",
    field: "meta_pixel",
    name: "Meta Pixel",
    short: "Meta Pixel",
    mark: { slug: "meta", hex: "0467DF" },
    placeholder: "Pixel ID, 15 or 16 digits",
    where: "In Meta's Events Manager, under the pixel's name.",
    shape: /^[1-9]\d{12,16}$/,
    wrong: "Only the ID: 15 or 16 digits, from Events Manager.",
    digits: true,
    inside: /(?:init['"]\s*,\s*['"]|tr\?id=|^\s*)([1-9]\d{12,16})\b/,
  },
  {
    kind: "ga4",
    field: "google_analytics",
    name: "Google Analytics",
    short: "Analytics",
    mark: { slug: "googleanalytics", hex: "E37400" },
    placeholder: "G-AB12CD34EF",
    where: "In Analytics: Admin, Data streams, Measurement ID.",
    shape: /^G-[A-Z0-9]{6,14}$/i,
    wrong: "Only the ID, like G-AB12CD34EF.",
    inside: /\b(G-[A-Z0-9]{6,14})\b/,
  },
  {
    kind: "ads",
    field: "google_ads",
    name: "Google Ads",
    short: "Google Ads",
    mark: { key: "googleads", logo: true, slug: "googleads", hex: "4285F4" },
    placeholder: "AW-123456789",
    where: "In Google Ads: Goals, Conversions, Tag setup.",
    shape: /^AW-\d{8,12}(\/[\w-]{8,40})?$/i,
    wrong: "Only the ID, like AW-123456789.",
    inside: /\b(AW-\d{8,12}(?:\/[\w-]{8,40})?)/,
    more: {
      field: "google_ads_label",
      name: "Conversion label",
      placeholder: "The part after the /",
      shape: /^[\w-]{8,40}$/,
      wrong: "Only the part after the / in Google Ads.",
      without: "Without the label, Google Ads doesn't count leads.",
    },
  },
  {
    kind: "clarity",
    field: "clarity",
    name: "Microsoft Clarity",
    short: "Clarity",
    mark: { key: "microsoft", logo: true, slug: null, hex: "5E5E5E" },
    placeholder: "Project ID, like ab12cd34ef",
    where: "Clarity records visits to your site. Say so in your privacy page.",
    shape: /^[a-z0-9]{6,32}$/i,
    wrong: "Only the project ID, like ab12cd34ef.",
    inside:
      /(?:clarity\.ms\/tag\/|projects\/view\/|script['"]\s*,\s*['"])([a-z0-9]{6,32})\b/i,
  },
  {
    kind: "linkedin",
    field: "linkedin",
    name: "LinkedIn",
    short: "LinkedIn",
    mark: { key: "linkedin", logo: true, slug: null, hex: "0A66C2" },
    placeholder: "Partner ID, like 1234567",
    where: "In Campaign Manager: Data, Signals manager, Insight Tag.",
    shape: /^[1-9]\d{3,9}$/,
    wrong: "Only the partner ID: digits, like 1234567.",
    digits: true,
    inside: /_linkedin_partner_id\s*=\s*['"]([1-9]\d{3,9})/,
    more: {
      field: "linkedin_conversion",
      name: "Conversion ID",
      placeholder: "Like 12345678",
      shape: /^[1-9]\d{3,11}$/,
      wrong: "Only the conversion ID: digits.",
      without: "Without a conversion ID, LinkedIn counts visits only.",
    },
  },
];

export const tagInfo = (kind: TagKind): TagInfo =>
  TAGS.find((item) => item.kind === kind)!;

/** What is wrong with a typed ID, in a few words; null when nothing is. */
export function codeProblem(field: Field, typed: string): string | null {
  const value = typed.trim();
  if (!value) return null;
  for (const tag of TAGS) {
    const box = tag.field === field ? tag : tag.more;
    if (box?.field === field) return box.shape.test(value) ? null : box.wrong;
  }
  return null;
}

/** The ID in a pasted code; null when the paste holds none (or is only the ID). */
export function idInside(kind: TagKind, pasted: string): string | null {
  const tag = tagInfo(kind);
  if (tag.shape.test(pasted.trim())) return null;
  return tag.inside.exec(pasted)?.[1] ?? null;
}
