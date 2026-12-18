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

it("changes nothing when the roles are known", async () => {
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
