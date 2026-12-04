"use client";

/** Local fictional evidence; the browser proof intercepts every API request. */
import { useEffect, useState } from "react";
import { BuyerProfileCard } from "../../leads/buyer-profile-card";
import { PageHeader } from "../../ui/kit";
import styles from "./preview.module.css";

export function BuyerPreview() {
  const [revision, setRevision] = useState(4);
  useEffect(() => {
    document.documentElement.dataset.theme =
      new URLSearchParams(window.location.search).get("theme") === "dark"
        ? "dark"
        : "light";
  }, []);
  return (
    <main className={styles.page}>
      <PageHeader title="Fictional buyer" context={["Buyer profile preview"]} />
      <BuyerProfileCard
        leadId="00000000-0000-4000-8000-000000000001"
        revision={revision}
        onChanged={() => setRevision((old) => old + 1)}
      />
    </main>
  );
}
