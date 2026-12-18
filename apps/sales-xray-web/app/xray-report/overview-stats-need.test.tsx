/**
 * Call Statistics without speaker roles (Dipak, 18 Dec 2026, call b0a58643):
 * each tile shows a quiet dash, not "Mark who is who on the call map" a word a
 * line, and one line under the row offers one Mark speakers button that opens
 * the speaker card. With the roles known, nothing changes.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ReportLookContext, VERSION_1_LOOK } from "../report-settings";
import {
  SpeakerProfilesContext,
  type SpeakerProfilesState,
} from "../speaker-profiles";
import { exampleView } from "./example";
import type { XrayView } from "./model";
import { OverviewScore } from "./overview";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

function noRoles(): XrayView {
  const view = exampleView();
  return {
    ...view,
    overview: {
      ...view.overview,
      stats: {
        ...view.overview.stats,
        talk: null,
        questions: null,
        longest: null,
      },
    },
  };
}

const speakers = (open?: () => void): SpeakerProfilesState => ({
  callId: "call",
  profiles: {},
  drafts: {},
  save: () => false,
  canSave: true,
  error: null,
  server: true,
  openSpeakers: open,
});

async function show(view: XrayView, state: SpeakerProfilesState | null) {
  await act(async () =>
    root.render(
      <ReportLookContext.Provider value={VERSION_1_LOOK}>
        <SpeakerProfilesContext.Provider value={state}>
          <OverviewScore view={view} />
        </SpeakerProfilesContext.Provider>
      </ReportLookContext.Provider>,
    ),
  );
}

const changeButton = () =>
  host.querySelector<HTMLButtonElement>('[aria-label="Change speakers"]');
const markButton = () =>
  [...host.querySelectorAll("button")].find(
    (b) => b.textContent === "Mark speakers",
  );

it("shows a dash per tile and one Mark speakers action that opens the card", async () => {
  const open = vi.fn();
  await show(noRoles(), speakers(open));
  expect(host.textContent).not.toContain("Mark who is who");
  expect(host.querySelectorAll('[aria-label="Not counted yet"]')).toHaveLength(
    3,
  );
  expect(host.textContent).toContain("Mark who’s speaking to count these.");
  const buttons = [...host.querySelectorAll("button")].filter(
    (b) => b.textContent === "Mark speakers",
  );
  expect(buttons).toHaveLength(1);
  await act(async () => markButton()!.click());
  expect(open).toHaveBeenCalledTimes(1);
});

it("says why without a button where this person can't mark the speakers", async () => {
  await show(noRoles(), speakers(undefined));
  expect(host.textContent).toContain("Mark who’s speaking to count these.");
  expect(markButton()).toBeUndefined();
  await show(noRoles(), null);
  expect(markButton()).toBeUndefined();
});

it("offers Change speakers beside the numbers, and opens the card", async () => {
  const open = vi.fn();
  const real = { ...exampleView(), illustrative: false };
  await show(real, speakers(open));
  expect(changeButton()?.textContent).toBe("Speakers");
  await act(async () => changeButton()!.click());
  expect(open).toHaveBeenCalledTimes(1);
  // One way in at a time, none without a card to open, none on the example.
  await show({ ...noRoles(), illustrative: false }, speakers(open));
  expect(changeButton()).toBeNull();
  await show(real, speakers(undefined));
  expect(changeButton()).toBeNull();
  await show(real, null);
  expect(changeButton()).toBeNull();
  await show({ ...real, illustrative: true }, speakers(open));
  expect(changeButton()).toBeNull();
});

it("asks for nothing when the roles are known", async () => {
  await show(exampleView(), speakers(vi.fn()));
  expect(host.textContent).not.toContain("Mark who’s speaking");
  expect(host.querySelector('[aria-label="Not counted yet"]')).toBeNull();
  expect(markButton()).toBeUndefined();
});

it("fills in the report's missing numbers from the map only once every voice has a role", async () => {
  const { withRoles } = await import("./panels");
  const local = exampleView().overview.stats;
  const server = noRoles().overview.stats;
  expect(withRoles(server, false, local)).toBe(server);
  expect(withRoles(server, true, local)).toEqual({
    ...local,
    duration: server.duration ?? local.duration,
  });
  expect(withRoles(local, true, server)).toEqual(local);
  expect(withRoles(null, false, local)).toBe(local);
});

/** The server's own block for a two-voice call, as it read it last. */
const counted = () => ({
  status: "available",
  duration_ms: 269_000,
  speakers: [
    {
      speaker_id: "a",
      role: "rep",
      role_source: "confirmed",
      talk_ms: 70_000,
      talk_share_percent: 70.4,
      questions: 9,
      longest_turn_ms: 41_000,
    },
    {
      speaker_id: "b",
      role: "prospect",
      role_source: "confirmed",
      talk_ms: 30_000,
      talk_share_percent: 29.6,
      questions: 2,
      longest_turn_ms: 12_000,
    },
  ],
  talk_share_percent: { rep: 70.4, prospect: 29.6 },
  questions_asked: { rep: 9, prospect: 2 },
  longest_rep_turn: { duration_ms: 41_000 },
});

it("swaps the numbers' sides as soon as the speakers are corrected", async () => {
  const { regroupStats } = await import("./structure");
  const next = regroupStats(counted(), { a: "prospect", b: "salesperson" });
  expect(next).toMatchObject({
    duration_ms: 269_000,
    talk_share_percent: { rep: 29.6, prospect: 70.4 },
    questions_asked: { rep: 2, prospect: 9 },
    longest_rep_turn: { duration_ms: 12_000 },
  });
  // A voice that is neither side leaves one side empty: no split to show.
  expect(regroupStats(counted(), { a: "other", b: "you" })).toMatchObject({
    talk_share_percent: { rep: null, prospect: null },
    questions_asked: { rep: null, prospect: null },
  });
});

it("keeps the server's numbers while the roles agree, or can't be split", async () => {
  const { regroupStats } = await import("./structure");
  const stats = counted();
  expect(regroupStats(stats, { a: "you", b: "prospect" })).toBe(stats);
  expect(regroupStats(stats, undefined)).toBe(stats);
  expect(regroupStats(stats, { a: "prospect" })).toBe(stats);
  const unsplit = {
    ...counted(),
    talk_share_percent: { rep: null, prospect: null },
  };
  expect(regroupStats(unsplit, { a: "prospect", b: "you" })).toBe(unsplit);
  expect(regroupStats(null, { a: "prospect", b: "you" })).toBeNull();
});
