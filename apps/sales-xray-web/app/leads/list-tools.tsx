"use client";

import { Fragment } from "react";
import { notify } from "../notice-center";
import { Button } from "../ui/kit";
import { Sheet } from "../ui/sheet";
import { displayPhone, when, type LeadDetail } from "./leads-client";
import styles from "./list-tools.module.css";

/** A small text-only format: stored notes are never interpreted as HTML. */
export function RichNote({ text }: { text: string }) {
  return (
    <span className={styles.note}>
      {text.split("\n").map((line, index) => (
        <span className={styles.noteLine} key={index}>
          {line.startsWith("- ") ? "• " : ""}
          {(line.startsWith("- ") ? line.slice(2) : line)
            .split(/(\*\*[^*]+\*\*|\*[^*]+\*)/g)
            .map((part, key) =>
              part.startsWith("**") && part.endsWith("**") ? (
                <strong key={key}>{part.slice(2, -2)}</strong>
              ) : part.startsWith("*") && part.endsWith("*") ? (
                <em key={key}>{part.slice(1, -1)}</em>
              ) : (
                <Fragment key={key}>{part}</Fragment>
              ),
            )}
        </span>
      ))}
    </span>
  );
}

export function NumberChoice({
  open,
  numbers,
  onPick,
  onClose,
}: {
  open: boolean;
  numbers: string[];
  onPick: (number: string) => void;
  onClose: () => void;
}) {
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Which number?"
      description="Choose the number to call."
    >
      <div className={styles.form}>
        {numbers.map((number, index) => (
          <div className={styles.number} key={number}>
            <Button variant="ghost" onClick={() => onPick(number)}>
              Call {displayPhone(number)}
              {index === 0 ? " · Main" : ""}
            </Button>
            <Button
              variant="ghost"
              onClick={() =>
                void navigator.clipboard.writeText(number).then(
                  () =>
                    notify({
                      id: "copy-phone",
                      tone: "success",
                      title: "Number copied",
                    }),
                  () =>
                    notify({
                      id: "copy-phone",
                      tone: "error",
                      title: "Could not copy the number",
                    }),
                )
              }
            >
              Copy
            </Button>
          </div>
        ))}
      </div>
    </Sheet>
  );
}

const LABELS: Record<string, string> = {
  catalogue: "Catalogue item",
  campaign: "Campaign",
  ad_set: "Ad set",
  ad: "Ad",
  form: "Form",
  page: "Social page",
  utm_source: "Source tag",
  utm_medium: "Medium tag",
  utm_campaign: "Campaign tag",
  utm_content: "Content tag",
  utm_term: "Search tag",
  gclid: "Google click",
  fbclid: "Facebook click",
  fbc: "Facebook click tag",
  fbp: "Facebook browser tag",
};
export function AttributionCard({ detail }: { detail: LeadDetail }) {
  const values = Object.entries(detail.attribution ?? {});
  if (
    !values.length &&
    !detail.events.some((event) => event.source_answers?.length)
  )
    return null;
  return (
    <section className={styles.card}>
      <h3>Where this lead came from</h3>
      <p>
        {[
          detail.lead.source_label,
          ...["campaign", "ad_set", "ad"].map(
            (key) => detail.attribution?.[key],
          ),
        ]
          .filter(Boolean)
          .join(" › ")}
      </p>
      <p>
        In {detail.lead.stage_label} since{" "}
        {when(detail.lead.stage_at ?? detail.lead.created_at)}
      </p>
      <details>
        <summary>Source details</summary>
        <dl>
          {values.map(([key, value]) => (
            <div key={key}>
              <dt>{LABELS[key] ?? key}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </details>
      {detail.events
        .filter(
          (event) => event.kind === "repeat" && event.source_answers?.length,
        )
        .map((event, index) => (
          <details key={index}>
            <summary>Enquiry · {when(event.at)}</summary>
            <dl>
              {event.source_answers?.map((field, key) => (
                <div key={key}>
                  <dt>{field.label}</dt>
                  <dd>{field.value}</dd>
                </div>
              ))}
            </dl>
          </details>
        ))}
    </section>
  );
}
