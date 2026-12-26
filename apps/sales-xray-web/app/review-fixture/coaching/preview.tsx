"use client";

import { useState, useSyncExternalStore } from "react";
import { PageHeader, Segmented } from "../../ui/kit";
import { CallCoachingStory } from "../../coaching/call-coaching";
import { parseCoaching } from "../../coaching/coaching-client";
import {
  CoachingResultBody,
  CoachingStory,
} from "../../coaching/coaching-page";
import { PAGE } from "../../coaching/coaching-copy";
import { parseCallCoaching } from "../../coaching/coaching-read";
import {
  CoachingSharingRead,
  CoachingWrites,
  type CoachingWriter,
} from "../../coaching/sharing-ui";
import type { readSharing } from "../../coaching/sharing-client";
import { parseTeamCoaching } from "../../coaching/team-contract";
import { TeamCoachingStory } from "../../coaching/team-coaching";
import styles from "../../coaching/coaching.module.css";
import sandbox from "./sandbox.json";
import acSandbox from "./sandbox-team.json";
import longQuote from "./long-quote.json";

type View = "call" | "me" | "team";
type Data = "review" | "sandbox";

const noSubscription = () => () => {};

const REACHES = [{ name: "Priya Shah", why: "admin" as const }];
const REVIEW_SHARING = {
  available: true,
  shared: false,
  revision: 0,
  reaches: REACHES,
};
const REVIEW_READ_SHARING: typeof readSharing = async () => ({
  data: REVIEW_SHARING,
  error: null,
});

/** Failed read, then a delayed current setting; no sharing change is sent. */
function sharingReadExample(): typeof readSharing {
  let attempts = 0;
  return async (signal) => {
    // Strict Mode abandons the first effect: it must not consume the example.
    await Promise.resolve();
    if (signal?.aborted)
      return {
        data: null,
        error: "Sharing setting couldn’t be loaded. Try again.",
      };
    if (++attempts === 1)
      return {
        data: null,
        error: "Sharing setting couldn’t be loaded. Try again.",
      };
    await new Promise((resolve) => setTimeout(resolve, 3000));
    return { data: { ...REVIEW_SHARING, revision: 7 }, error: null };
  };
}

/** The review has no account behind it: a tap shows its flow, nothing is sent. */
const REVIEW_WRITES: CoachingWriter = {
  sharing: async (shared, revision) => ({
    data: { available: true, shared, revision: revision + 1, reaches: REACHES },
    error: null,
  }),
  context: async () => ({ data: true, error: null }),
  feedback: async () => ({ data: true, error: null }),
};

/** Opt-in fictional pending/error/retry example; never calls the API. */
function contextSaveExample(): CoachingWriter {
  let attempts = 0;
  return {
    ...REVIEW_WRITES,
    context: async () => {
      const attempt = ++attempts;
      await new Promise((resolve) => setTimeout(resolve, 3000));
      return attempt === 1
        ? { data: null, error: "Not saved. Try again." }
        : { data: true, error: null };
    },
  };
}

/** Slow agreement, one failure then retry; no account or feedback is written. */
function feedbackSaveExample(): CoachingWriter {
  let attempts = 0;
  return {
    ...REVIEW_WRITES,
    feedback: async () => {
      const attempt = ++attempts;
      await new Promise((resolve) => setTimeout(resolve, 3000));
      return attempt === 1
        ? { data: null, error: "Not saved. Try again." }
        : { data: true, error: null };
    },
  };
}

/** Keep the chosen level in the address, so a reload or a link opens it. */
function remember(key: "view" | "data", value: string) {
  const url = new URL(window.location.href);
  url.searchParams.set(key, value);
  window.history.replaceState(window.history.state, "", url);
}

/**
 * Synthetic payloads through the real parsers and screens: the design review
 * set (Dipak clip preview and locked states) and AC Sandbox, built from the
 * synthetic-v1 calls by the server's sandbox adapter (60 fictional reps).
 */
export function CoachingFixture() {
  // ?view=me|team and ?data=sandbox open a level; a tap then takes over.
  const query = new URLSearchParams(
    useSyncExternalStore(
      noSubscription,
      () => window.location.search,
      () => "",
    ),
  );
  const linked = query.get("view");
  const [chosenView, setView] = useState<View | null>(null);
  const [chosenData, setData] = useState<Data | null>(null);
  const [contextSaveWrites] = useState(contextSaveExample);
  const [feedbackSaveWrites] = useState(feedbackSaveExample);
  const [sharingRead] = useState(sharingReadExample);
  const view: View =
    chosenView ?? (linked === "me" || linked === "team" ? linked : "call");
  const data: Data =
    chosenData ?? (query.get("data") === "sandbox" ? "sandbox" : "review");
  const contextSave =
    data === "review" && query.get("example") === "context-save";
  const sharingRetry =
    data === "review" && query.get("example") === "sharing-retry";
  const feedbackSave =
    data === "review" && query.get("example") === "feedback-save";
  // A call whose coaching isn't made yet: calm, with one way on.
  const notYet = data === "review" && query.get("example") === "not-yet";
  const set = data === "sandbox" ? acSandbox : sandbox;
  // An opt-in, dev-only reproduction of the retained long-quote lesson.
  const callPayload =
    data === "sandbox" && query.get("example") === "long-quote"
      ? longQuote.call
      : set.call;
  const call = parseCallCoaching(callPayload, callPayload.submission_id);
  const me = parseCoaching(data === "sandbox" ? acSandbox.rep : sandbox.me);
  // Dev-only fictional example: a current rep focus absent from historic
  // totals. Names, focuses and destinations still come from the same set.
  const currentFocusExample =
    data === "sandbox" && query.get("example") === "current-focus-areas";
  const noFocusExample =
    data === "sandbox" && query.get("example") === "no-focus-reps";
  const team = parseTeamCoaching(
    currentFocusExample
      ? {
          ...set.team,
          suggestions: set.team.suggestions.filter(
            (row) => row.skill_id !== acSandbox.team.reps[0].skill_id,
          ),
        }
      : noFocusExample
        ? {
            ...set.team,
            reps: set.team.reps.map((rep, index) =>
              index === 8 || index === 19
                ? { ...rep, skill_id: null, focus_label: null }
                : rep,
            ),
          }
        : set.team,
  );
  return (
    <CoachingWrites.Provider
      value={
        contextSave
          ? contextSaveWrites
          : feedbackSave
            ? feedbackSaveWrites
            : REVIEW_WRITES
      }
    >
      <CoachingSharingRead.Provider
        value={sharingRetry ? sharingRead : REVIEW_READ_SHARING}
      >
        <div className={styles.root}>
          <PageHeader
            title="Coaching review"
            context={
              data === "sandbox"
                ? [
                    "AC Sandbox",
                    // The fixture's own totals, so a dataset refresh never leaves
                    // a stale number in the header.
                    `${acSandbox.team.analysed_calls.toLocaleString("en-IN")} fictional calls, ${acSandbox.team.rep_count} fictional reps`,
                    ...(currentFocusExample
                      ? ["Filter example: one current focus has no team total"]
                      : []),
                    ...(noFocusExample
                      ? ["Filter example: two reps have no focus shown"]
                      : []),
                  ]
                : [
                    "Synthetic sandbox data",
                    "Clip preview and lock states for design review",
                    "Taps here aren’t saved",
                  ]
            }
            actions={
              <>
                <Segmented<Data>
                  data-sx-feature="review_coaching_data"
                  telemetryValues={["review", "sandbox"]}
                  label="Data"
                  value={data}
                  onChange={(next) => {
                    setData(next);
                    remember("data", next);
                  }}
                  items={[
                    { key: "review", label: "Design review" },
                    { key: "sandbox", label: "AC Sandbox" },
                  ]}
                />
                <Segmented<View>
                  data-sx-feature="review_coaching_coaching_level"
                  telemetryValues={["call", "me", "team"]}
                  label="Coaching level"
                  value={view}
                  onChange={(next) => {
                    setView(next);
                    remember("view", next);
                  }}
                  items={[
                    { key: "call", label: "This call" },
                    {
                      key: "me",
                      label: data === "sandbox" ? "One rep" : "My coaching",
                    },
                    { key: "team", label: "Team" },
                  ]}
                />
              </>
            }
          />
          {view === "call" && notYet ? (
            <CoachingResultBody
              result={{ data: null, error: PAGE.notYet, notYet: true }}
              callId={callPayload.submission_id}
              retry={() => {}}
            />
          ) : view === "call" && call ? (
            <CallCoachingStory coaching={call} />
          ) : null}
          {view === "me" ? (
            <CoachingStory
              coaching={me}
              readOnly={data === "sandbox"}
              sharing={sharingRetry ? undefined : REVIEW_SHARING}
            />
          ) : null}
          {view === "team" && team ? (
            <TeamCoachingStory coaching={team} />
          ) : null}
        </div>
      </CoachingSharingRead.Provider>
    </CoachingWrites.Provider>
  );
}
