"use client";

/** Local fictional proof of the real form; the browser runner intercepts every API request. */
import { useEffect, useState } from "react";
import { AddLeadDialog } from "../../leads/capture-dialogs";
import { Button } from "../../ui/kit";

export function AddLeadPreview() {
  const [open, setOpen] = useState(false);
  const [added, setAdded] = useState<string | null>(null);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    document.documentElement.dataset.theme =
      params.get("theme") === "dark" ? "dark" : "light";
    const language = params.get("lang");
    document.documentElement.lang =
      language === "hi" || language === "mr" ? language : "en";
  }, []);
  return (
    <main>
      <h1>Fictional Add lead</h1>
      <Button
        data-sx-feature="review_add_lead_add_a_lead"
        onClick={() => setOpen(true)}
      >
        Add a lead
      </Button>
      {added ? <p role="status">Added: {added}</p> : null}
      {open ? (
        <AddLeadDialog
          open
          canManage
          onClose={() => setOpen(false)}
          onAdded={(id) => {
            setAdded(id);
            setOpen(false);
          }}
        />
      ) : null}
    </main>
  );
}
