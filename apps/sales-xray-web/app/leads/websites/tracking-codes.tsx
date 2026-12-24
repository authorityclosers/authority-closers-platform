"use client";

/**
 * A site's own tracking codes, as easy as pasting an ID: Meta pixel, Google Analytics and
 * Google Ads. IDs only, checked for their shape here and on the server; the website line
 * starts them on that site and tells them of each lead once (public/sx.js).
 */

import { Check } from "lucide-react";
import { useId, useState } from "react";

import { notify } from "../../notice-center";
import { BrandMark } from "../../report-entities";
import { Button } from "../../ui/kit";
import { LeadsError } from "../leads-client";
import {
  saveWebsiteTags,
  type SiteTags,
  type Website,
  type Websites,
} from "./websites-client";
import styles from "./websites.module.css";

type Field = keyof SiteTags;
type Draft = Record<Field, string>;

const EMPTY: SiteTags = {
  meta_pixel: null,
  google_analytics: null,
  google_ads: null,
  google_ads_label: null,
};

const CODES: {
  field: Field;
  name: string;
  slug: string;
  hex: string;
  placeholder: string;
  shape: RegExp;
  wrong: string;
}[] = [
  {
    field: "meta_pixel",
    name: "Meta pixel",
    slug: "meta",
    hex: "0467DF",
    placeholder: "Pixel ID, 15 or 16 digits",
    shape: /^[1-9]\d{12,16}$/,
    wrong: "Only the ID: 15 or 16 digits, from Events Manager.",
  },
  {
    field: "google_analytics",
    name: "Google Analytics",
    slug: "googleanalytics",
    hex: "E37400",
    placeholder: "G-AB12CD34EF",
    shape: /^G-[A-Z0-9]{6,14}$/i,
    wrong: "Only the ID, like G-AB12CD34EF.",
  },
  {
    field: "google_ads",
    name: "Google Ads",
    slug: "googleads",
    hex: "4285F4",
    placeholder: "AW-123456789",
    shape: /^AW-\d{8,12}(\/[\w-]{8,40})?$/i,
    wrong: "Only the ID, like AW-123456789.",
  },
];
const LABEL = /^[\w-]{8,40}$/;

const draftOf = (tags: SiteTags): Draft => ({
  meta_pixel: tags.meta_pixel ?? "",
  google_analytics: tags.google_analytics ?? "",
  google_ads: tags.google_ads ?? "",
  google_ads_label: tags.google_ads_label ?? "",
});

/** What is wrong with a typed ID, in a few words; null when nothing is. */
export function codeProblem(field: Field, typed: string): string | null {
  const value = typed.trim();
  if (!value) return null;
  if (field === "google_ads_label")
    return LABEL.test(value)
      ? null
      : "Only the part after the / in Google Ads.";
  const code = CODES.find((item) => item.field === field)!;
  return code.shape.test(value) ? null : code.wrong;
}

const hasCodes = (tags: SiteTags | undefined) =>
  Boolean(tags && Object.values(tags).some(Boolean));

export function TrackingCodes({
  site,
  sites,
  onData,
}: {
  site: Website;
  sites: Website[];
  onData: (next: Websites) => void;
}) {
  const kept = site.tags ?? EMPTY;
  const base = JSON.stringify(kept);
  const [draft, setDraft] = useState<Draft>(() => draftOf(kept));
  const [from, setFrom] = useState(base);
  const [busy, setBusy] = useState(false);
  const [left, setLeft] = useState<Partial<Record<Field, boolean>>>({});
  const id = useId();
  // Saved (here or by someone else): the boxes show what is kept now.
  if (from !== base) {
    setFrom(base);
    setDraft(draftOf(kept));
  }
  const values = draftOf(kept);
  const fields = Object.keys(draft) as Field[];
  const changed = fields.some((field) => draft[field].trim() !== values[field]);
  const wrong = fields.some((field) => codeProblem(field, draft[field]));
  const twin = hasCodes(site.tags)
    ? undefined
    : sites.find(
        (item) => item.site_id !== site.site_id && hasCodes(item.tags),
      );

  const save = async () => {
    setBusy(true);
    try {
      const value = (field: Field) => draft[field].trim() || null;
      onData(
        await saveWebsiteTags(site.site_id, {
          meta_pixel: value("meta_pixel"),
          google_analytics: value("google_analytics"),
          google_ads: value("google_ads"),
          google_ads_label: value("google_ads") && value("google_ads_label"),
        }),
      );
      setLeft({});
      notify({
        id: "website-tags",
        tone: "success",
        title: "Saved. They start with the next visit.",
        timeout: 5000,
      });
    } catch (reason) {
      notify({
        id: "website-tags",
        tone: "error",
        title: "The codes weren't saved",
        message:
          reason instanceof LeadsError
            ? reason.message
            : "Sales XRay isn't answering. Try again.",
      });
    } finally {
      setBusy(false);
    }
  };

  const box = (
    field: Field,
    name: string,
    placeholder: string,
    feature: string,
  ) => {
    const problem = left[field] ? codeProblem(field, draft[field]) : null;
    return (
      <span className={styles.codeBox}>
        <input
          data-sx-feature={feature}
          className={styles.input}
          value={draft[field]}
          placeholder={placeholder}
          aria-label={name}
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem ? `${id}-${field}` : undefined}
          autoCapitalize="none"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
          inputMode={field === "meta_pixel" ? "numeric" : "text"}
          maxLength={80}
          onChange={(event) => {
            const typed = event.target.value;
            setDraft((now) => ({ ...now, [field]: typed }));
          }}
          onBlur={() => setLeft((now) => ({ ...now, [field]: true }))}
        />
        {problem ? (
          <small id={`${id}-${field}`} className={styles.codeWrong}>
            {problem}
          </small>
        ) : null}
      </span>
    );
  };

  return (
    <section aria-label="Tracking codes">
      <h4 className={styles.listHead}>Tracking codes</h4>
      <div className={styles.codes}>
        {CODES.map((code) => (
          <div key={code.field} className={styles.codeRow}>
            <span className={styles.codeName}>
              <BrandMark brand={{ ...code, key: undefined }} size={20} />
              {code.name}
            </span>
            {box(
              code.field,
              `${code.name} ID`,
              code.placeholder,
              `lead_websites_code_${code.field}`,
            )}
            {code.field === "google_ads" && draft.google_ads.trim()
              ? /\//.test(draft.google_ads)
                ? null
                : box(
                    "google_ads_label",
                    "Google Ads conversion label",
                    "Conversion label",
                    "lead_websites_code_google_ads_label",
                  )
              : null}
          </div>
        ))}
        {draft.google_ads.trim() &&
        !draft.google_ads.includes("/") &&
        !draft.google_ads_label.trim() ? (
          <p className={styles.hint}>
            Without the label, Google Ads doesn&apos;t count leads.
          </p>
        ) : null}
        <p className={styles.hint}>
          Each lead counts once. A page that already has its own pixel or tag
          keeps it, and ours stays off.
        </p>
        {changed ? (
          <Button
            data-sx-feature="lead_websites_codes_save"
            variant="primary"
            className={styles.wide}
            disabled={busy || wrong}
            onClick={() => void save()}
          >
            <Check size={16} aria-hidden="true" />
            {busy ? "Saving…" : "Save codes"}
          </Button>
        ) : twin ? (
          <Button
            data-sx-feature="lead_websites_codes_same"
            className={styles.chip}
            onClick={() => setDraft(draftOf(twin.tags ?? EMPTY))}
          >
            Same as {twin.host}
          </Button>
        ) : null}
      </div>
    </section>
  );
}
