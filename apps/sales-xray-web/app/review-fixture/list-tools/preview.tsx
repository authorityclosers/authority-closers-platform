"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { AttributionCard, NumberChoice } from "../../leads/list-tools";
import { History, NoteBox } from "../../leads/lead-sheet";
import { ExportLeadsSheet } from "../../leads/export-leads";
import { FilterSheet } from "../../leads/lead-filters";
import { DeleteLeadsSheet } from "../../leads/delete-leads";
import { fixtureDetail } from "../lead-pipeline/lead-pipeline-data";
import { Button } from "../../ui/kit";
import { DsScope } from "../../ds/scope";

import { withDisplayNames } from "../../display-name";
const detail = withDisplayNames(
  fixtureDetail(),
  new Set(["name", "actor_name", "owner_name"]),
);
const subscribe = () => () => undefined;
detail.attribution = {
  campaign: "Spring enquiries",
  ad_set: "Course interests",
  ad: "Evening classes",
  form: "Request a call",
  utm_source: "newsletter",
  gclid: "fictional-click",
};
detail.phone_numbers = ["+919876543210", "+919123456780"];

export function ListToolsPreview() {
  const [mode, setMode] = useState("");
  const mounted = useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
  useEffect(() => {
    const original = window.fetch;
    const preview = new URLSearchParams(window.location.search);
    window.fetch = async (input, init) => {
      const path = String(input);
      if (path.includes("/source-options") && preview.has("failure"))
        return Response.json(
          { detail: "The source choices are offline." },
          { status: 503 },
        );
      if (path.includes("/removal-impact") && preview.has("loading"))
        return new Promise<Response>(() => undefined);
      if (path.includes("/source-options"))
        return Response.json({
          catalogue: [{ value: "Evening course", label: "Evening course" }],
          campaign: [{ value: "Spring enquiries", label: "Spring enquiries" }],
          ad_set: [],
          ad: [],
          form: [],
          page: [],
          import_batch: [],
        });
      if (path.includes("/removal-impact"))
        return Response.json({
          leads: 1,
          calls: 3,
          notes: 2,
          tasks: 1,
          meetings: 1,
        });
      if (path.includes("/v1/")) return Response.json({});
      return original(input, init);
    };
    return () => {
      window.fetch = original;
    };
  }, []);
  if (!mounted) return <p aria-busy>Loading lead tools…</p>;
  return (
    <DsScope>
      <main
        data-list-tools-fixture
        style={{ maxWidth: 720, margin: "0 auto", padding: 20, minWidth: 0 }}
      >
        <h1>Lead tools</h1>
        <p>Fictional review data</p>
        <nav
          aria-label="Review tools"
          style={{ display: "flex", flexWrap: "wrap", gap: 8 }}
        >
          {["Export", "Filters", "Numbers", "Bin"].map((label) => (
            <Button
              data-sx-feature="review_list_tools_mode"
              variant="ghost"
              key={label}
              onClick={() => setMode(label)}
            >
              {label}
            </Button>
          ))}
        </nav>
        <AttributionCard detail={detail} />
        <h2>Call history</h2>
        <History events={detail.events} />
        <h2>Add a note</h2>
        <NoteBox leadId={detail.lead.lead_id} onSaved={() => undefined} />
        <ExportLeadsSheet
          open={mode === "Export"}
          onClose={() => setMode("")}
          filter={{ scope: "mine" }}
        />
        <FilterSheet
          open={mode === "Filters"}
          filters={{
            who: "mine",
            pipeline: null,
            q: "",
            more: { campaign: "Spring enquiries" },
          }}
          defaultWho="mine"
          canPickWho={false}
          pipes={[]}
          onApply={() => undefined}
          onClose={() => setMode("")}
        />
        <NumberChoice
          open={mode === "Numbers"}
          numbers={detail.phone_numbers ?? []}
          onPick={() => setMode("")}
          onClose={() => setMode("")}
        />
        {mode === "Bin" ? (
          <DeleteLeadsSheet
            open
            leads={[detail.lead]}
            onDeleted={() => setMode("")}
            onClose={() => setMode("")}
          />
        ) : null}
      </main>
    </DsScope>
  );
}
