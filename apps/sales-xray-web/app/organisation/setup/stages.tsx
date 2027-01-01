"use client";
import { ChevronLeft, Megaphone } from "lucide-react";
import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { LeadsError } from "../../leads/leads-client";
import { useBackClose } from "../../ui/back-close";
import { Picker } from "../../ui/picker";
import { AppLogo } from "../../leads/app-card";
import { Door, Family, Fault, Part, Soft } from "../../settings/family";
import {
  readAds,
  readJourney,
  readPipelines,
  readTemplates,
  type JourneyView,
  type PipelinesView,
  type ProviderView,
  type TemplateView,
} from "../../leads/journey/journey-client";
import { onOverlayEntry } from "../../leads/list-address";
import { isSales } from "../../leads/lists/lists";
import { ListPurpose, NewList, RecentMoves, useTeam } from "./list-purpose";
import { StageEditor } from "./stage-editor";
import { AdPlaces } from "./ad-places";
import { isLearning, isSending, nameList, placeState } from "./ad-places-model";
import roadStyles from "./stage-road.module.css";
import editorStyles from "./stage-editor.module.css";
import styles from "./setup.module.css";

/** The road's own shape while it is on its way: nothing moves when it comes. */
function RoadGhost() {
  return (
    <div role="status" aria-busy="true" aria-label="Loading lead stages">
      <Family>
        <div className={roadStyles.ghostSay} />
        <div
          className={roadStyles.road}
          style={{ "--top": 5 } as CSSProperties}
          data-ghost=""
        >
          {[5, 4, 3, 2, 1, 0].map((up) => (
            <div
              key={up}
              className={roadStyles.step}
              data-foot={up ? undefined : ""}
              style={{ "--up": up, zIndex: 6 - up } as CSSProperties}
            >
              <div className={roadStyles.face} />
            </div>
          ))}
        </div>
      </Family>
    </div>
  );
}

/** The way to "Where your stages go", saying how it stands. */
function AdsDoor({
  providers,
  onOpen,
}: {
  providers: ProviderView[] | null;
  onOpen: () => void;
}) {
  const states = (providers ?? []).map((provider) => ({
    provider,
    state: placeState(provider),
  }));
  const wrong = states.find(({ state }) => state === "fault");
  const on = states.filter(({ provider }) => isLearning(provider));
  const asking = states.find(({ state }) => isSending(state));
  return (
    <Part>
      <Door
        feature="org_setup_stages_ad_platforms"
        mark={
          on.length ? (
            <AppLogo
              brands={on.slice(0, 2).map(({ provider }) => provider.brand)}
              size={40}
            />
          ) : undefined
        }
        icon={Megaphone}
        name="Where your stages go"
        tone={
          wrong ? "problem" : on.length ? "good" : asking ? "action" : undefined
        }
        said={
          wrong
            ? `${wrong.provider.name} needs you`
            : on.length
              ? `${nameList(on.map(({ provider }) => provider.name))} ${on.length > 1 ? "hear" : "hears"} them`
              : asking
                ? `${asking.provider.name} waits for your yes`
                : "Tell your ads who became a customer"
        }
        onClick={onOpen}
      />
    </Part>
  );
}

/** Lead stages: every way here (Leads setup, More, Settings) shows this one
 *  screen; `bare` leaves the title to a page that has its own. */
export function OrganisationStages({ bare = false }: { bare?: boolean }) {
  const [view, setView] = useState<JourneyView | null>(null);
  const [pipes, setPipes] = useState<PipelinesView | null>(null);
  const [noPipes, setNoPipes] = useState(false);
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
  // A change undone: what each list is for and its stages read again.
  const [again, setAgain] = useState(0);
  const undone = useCallback(() => {
    setAgain((value) => value + 1);
    setAttempt((value) => value + 1);
  }, []);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    readPipelines().then(
      (next) => {
        if (live) setPipes(next);
      },
      () => {
        if (live) setNoPipes(true);
      },
    );
    return () => {
      live = false;
    };
  }, [again]);
  useEffect(() => {
    let live = true;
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
          setError(
            reason instanceof LeadsError && reason.status < 500
              ? reason.message
              : "Your stages didn't load.",
          );
        }
      },
    );
    return () => {
      live = false;
    };
  }, [pipeline, attempt]);
  // What the ad platforms are sent: the first list's stages, for a manager.
  const [providers, setProviders] = useState<ProviderView[] | null>(null);
  const canEdit = view?.canEdit === true;
  const version = view?.version;
  useEffect(() => {
    if (!canEdit || ads) return;
    let live = true;
    readAds().then(
      (next) => {
        if (live)
          setProviders(
            next.providers.filter((item) => item.available && item.configured),
          );
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [canEdit, ads, version]);
  const choosePipeline = (next: string) => {
    setPipeline(next);
    setView(null);
    const say = () => {
      const url = new URL(window.location.href);
      if (url.pathname !== path) return;
      url.searchParams.set("pipeline", next);
      window.history.replaceState(window.history.state, "", url);
    };
    const path = window.location.pathname;
    say();
    // Made in a sheet, which stands on an entry of its own: that one goes as
    // the sheet closes, and the page's own entry says it then.
    if (onOverlayEntry())
      window.addEventListener("popstate", () => window.setTimeout(say, 0), {
        once: true,
      });
  };
  const lists = pipes?.pipelines ?? [];
  const current = lists.find((item) => item.key === pipeline);
  const sells = isSales(current?.purpose);
  const mixed = lists.some((item) => !isSales(item.purpose));
  // Another list says what it is for above its stages: both come together.
  const about = pipeline !== "main";
  const team = useTeam(about && pipes?.canEdit === true && !sells);
  const waits =
    about && !noPipes && (!pipes || (pipes.canEdit && !sells && team === null));
  if (!view || waits)
    return (
      <div className={styles.stack}>
        {error ? (
          <Family>
            <Fault
              act={
                <Soft
                  feature="org_setup_stages_try_loading_stages_again"
                  onClick={() => {
                    setError(null);
                    setAttempt((value) => value + 1);
                  }}
                >
                  Try again
                </Soft>
              }
            >
              {error}
            </Fault>
          </Family>
        ) : (
          // A status, as the other loaders are: a label on a plain div has no
          // role to carry it (axe aria-prohibited-attr, 8 Nov 2026).
          <RoadGhost />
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
        <AdPlaces version={view.version} />
      </div>
    );
  return (
    <div className={styles.stack}>
      {bare ? null : (
        <header className={styles.head}>
          <div>
            <h2>Lead stages</h2>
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
          options={
            // Sales first, then the lists beside it under a heading.
            mixed
              ? [
                  ...lists.filter((item) => isSales(item.purpose)),
                  ...lists.filter((item) => !isSales(item.purpose)),
                ].map((item) => ({
                  key: item.key,
                  label: item.name,
                  group: isSales(item.purpose) ? "Sales" : "Not in sales",
                }))
              : lists.map((item) => ({ key: item.key, label: item.name }))
          }
          onChange={(key) => {
            if (key !== null) choosePipeline(key);
          }}
        />
      ) : null}
      {pipes?.canEdit && current && !current.main && pipeline !== "main" ? (
        <ListPurpose
          key={current.key}
          list={current}
          team={team}
          onSaved={(next, stages) => {
            setPipes(next);
            if (stages) setAttempt((value) => value + 1);
          }}
        />
      ) : null}
      <StageEditor
        key={`${pipeline}:${sells}`}
        view={view}
        pipeline={pipeline}
        sells={sells}
        word={sells ? undefined : (current?.word ?? undefined)}
        templates={sells ? templates : null}
        ads={
          pipeline === "main" && providers
            ? providers.filter((item) => item.on && item.destination)
            : null
        }
        onAds={() => setAds(true)}
        onSaved={setView}
      />
      {pipeline === "main" && view.canEdit ? (
        <Family>
          <AdsDoor providers={providers} onOpen={() => setAds(true)} />
        </Family>
      ) : null}
      {pipes?.canEdit ? (
        <NewList
          view={pipes}
          onMade={(next, key) => {
            setPipes(next);
            choosePipeline(key);
          }}
        />
      ) : null}
      {pipes?.canEdit && lists.length > 1 ? (
        <RecentMoves onUndone={undone} />
      ) : null}
    </div>
  );
}
