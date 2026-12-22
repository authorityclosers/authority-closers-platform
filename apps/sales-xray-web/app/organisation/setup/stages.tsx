"use client";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";
import { notify } from "../../notice-center";
import { useBackClose } from "../../ui/back-close";
import { Skeleton } from "../../ui/kit";
import { Picker } from "../../ui/picker";
import { AdPlatforms } from "../../leads/journey/ad-platforms";
import {
  readJourney,
  readPipelines,
  readTemplates,
  type JourneyView,
  type PipelinesView,
  type TemplateView,
} from "../../leads/journey/journey-client";
import { StageEditor } from "./stage-editor";
import editorStyles from "./stage-editor.module.css";
import styles from "./setup.module.css";

/** Lead stages (owner + Dipak, 31 Oct 2026): the title, one line, the editor. Every
 *  way here (Leads setup, More → Lead stages, Settings) shows this one screen; `bare`
 *  leaves the title to a page that has its own (lead-stages-screen.tsx). */
export function OrganisationStages({ bare = false }: { bare?: boolean }) {
  const [view, setView] = useState<JourneyView | null>(null);
  const [pipes, setPipes] = useState<PipelinesView | null>(null);
  const [templates, setTemplates] = useState<TemplateView[] | null>(null);
  const [pipeline, setPipeline] = useState(() =>
    typeof window === "undefined"
      ? "main"
      : (new URLSearchParams(window.location.search).get("pipeline") ?? "main"),
  );
  const [ads, setAds] = useState(
    () =>
      typeof window !== "undefined" &&
      new URLSearchParams(window.location.search).has("ads"),
  );
  // Back from Ad platforms comes to the stages it was opened from.
  useBackClose(ads, () => setAds(false));
  // Its own entry says so in the address, so a reload stays on Ad platforms.
  // After useBackClose, whose entry comes a microtask after its effect.
  useEffect(() => {
    queueMicrotask(() => {
      const url = new URL(window.location.href);
      if (url.searchParams.has("ads") === ads) return;
      if (ads) url.searchParams.set("ads", "1");
      else url.searchParams.delete("ads");
      window.history.replaceState(window.history.state, "", url);
    });
  }, [ads]);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    readPipelines().then(
      (next) => {
        if (live) setPipes(next);
      },
      () => undefined,
    );
    readTemplates().then(
      (next) => {
        if (live) setTemplates(next);
      },
      () => {
        if (live) setTemplates([]);
      },
    );
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    let live = true;
    readJourney(pipeline).then(
      (next) => {
        if (live) {
          setView(next);
          setError(null);
        }
      },
      (reason) => {
        if (live) {
          setError("Stages didn't load.");
          notify({
            id: "org-stage",
            tone: "error",
            title: "Stages didn't load",
            message: reason instanceof Error ? reason.message : "Try again.",
          });
        }
      },
    );
    return () => {
      live = false;
    };
  }, [pipeline, attempt]);
  const choosePipeline = (next: string) => {
    setPipeline(next);
    setView(null);
    const url = new URL(window.location.href);
    url.searchParams.set("pipeline", next);
    window.history.replaceState(window.history.state, "", url);
  };
  if (!view)
    return (
      <div className={styles.stack}>
        {error ? (
          <button
            data-sx-feature="org_setup_stages_try_loading_stages_again"
            className={styles.button}
            onClick={() => setAttempt((value) => value + 1)}
          >
            Try loading stages again
          </button>
        ) : (
          // A status, as the other loaders are: a label on a plain div has no
          // role to carry it (QA robot a6cd56b0, 8 Nov 2026, axe
          // aria-prohibited-attr at 1920).
          // In the page's own shape, the preview's row and then the list, so
          // nothing moves when they come.
          <div
            role="status"
            aria-busy="true"
            aria-label="Loading lead stages"
            className={editorStyles.editor}
          >
            <Skeleton height={48} />
            <Skeleton height={440} />
          </div>
        )}
      </div>
    );
  if (ads)
    return (
      <div className={styles.stack}>
        <button
          data-sx-feature="org_setup_lead_stages"
          type="button"
          className={editorStyles.back}
          data-bare={bare || undefined}
          onClick={() => setAds(false)}
        >
          <ChevronLeft size={18} aria-hidden="true" />
          Lead stages
        </button>
        <AdPlatforms version={view.version} />
      </div>
    );
  return (
    <div className={styles.stack}>
      {bare ? null : (
        <header className={styles.head}>
          <div>
            <h2>Lead stages</h2>
            <p>What your sellers see</p>
          </div>
        </header>
      )}
      {pipes && pipes.pipelines.length > 1 ? (
        <Picker
          data-sx-feature="org_setup_stages_stage_list"
          sxKeys={["main", "inbound", "cold"]}
          title="Stage list"
          ariaLabel="Stage list"
          value={pipeline}
          options={pipes.pipelines.map((item) => ({
            key: item.key,
            label: item.name,
          }))}
          onChange={(key) => {
            if (key !== null) choosePipeline(key);
          }}
        />
      ) : null}
      <StageEditor
        key={pipeline}
        view={view}
        pipeline={pipeline}
        templates={templates}
        onSaved={setView}
      />
      {pipeline === "main" && view.canEdit ? (
        <button
          data-sx-feature="org_setup_stages_ad_platforms"
          type="button"
          className={editorStyles.linkRow}
          onClick={() => setAds(true)}
        >
          Ad platforms
          <ChevronRight size={18} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}
