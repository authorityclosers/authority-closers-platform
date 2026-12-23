import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/** The code asked for that is not Home's own. */
const asked = vi.hoisted(() => [] as string[]);
vi.mock("../leads/lead-sheet", () => {
  asked.push("the lead's sheet");
  return {
    LeadSheet: (props: {
      leadId: string;
      intent: string | null;
      framed: string;
      onClose: () => void;
    }) => (
      <button type="button" onClick={props.onClose}>
        {`${props.leadId} ${props.intent ?? "open"} ${props.framed}`}
      </button>
    ),
  };
});
vi.mock("../calls/phone-calls", () => {
  asked.push("the Calls page");
  return { CallRowsSkeleton: () => null };
});
vi.mock("../leads/work-views", () => {
  asked.push("the Leads page's views");
  return { CallBand: () => null };
});
vi.mock("../leads/pipeline/blocks", () => {
  asked.push("a stage sheet's parts");
  return { amountOf: () => null };
});
vi.mock("../leads/tasks-view", () => {
  asked.push("the Tasks page");
  return { forWhom: () => "" };
});
vi.mock("../leads/leads-client", async (original) => ({
  ...(await original<typeof import("../leads/leads-client")>()),
  readLeadAhead: vi.fn(),
}));

import { handOverLead } from "../leads/lead-handoff";
import { announceWorkspaceChange } from "../workspace-change";
import { HomeLeadHost, readTileList } from "./home-lead";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it("opens Home with its own code: a lead's and a stage's sheet, the Calls page, the Tasks page and Leads' views are not in it", async () => {
  await import("./dashboard-view");
  expect(asked).toEqual([]);
});

it("asks for the lead's sheet as a finger lands on a lead, and opens it over Home", async () => {
  act(() =>
    root.render(
      <HomeLeadHost me={null} onChanged={() => undefined}>
        <a href="/leads?lead=lead-1">Asha</a>
        <a href="/leads">All leads</a>
      </HomeLeadHost>,
    ),
  );
  const [lead, all] = host.querySelectorAll("a");
  const press = (link: Element) =>
    act(async () => {
      link.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    });
  const sheet = () => host.querySelector("button");
  await press(all);
  expect(asked).toEqual([]);
  await press(lead);
  await vi.waitFor(() => expect(asked).toEqual(["the lead's sheet"]));
  expect(sheet()).toBeNull();

  const tap = () =>
    act(async () => {
      lead.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
      await new Promise((done) => setTimeout(done));
    });
  await tap();
  expect(sheet()?.textContent).toBe("lead-1 open sheet");
  act(() => sheet()?.click());
  expect(sheet()).toBeNull();

  // Home's Call: the same sheet, ready to call.
  handOverLead("lead-1", true);
  await tap();
  expect(sheet()?.textContent).toBe("lead-1 call sheet");
  expect(asked).toHaveLength(1);
});

it("reads a tile's list again in the workspace the person moved to", async () => {
  let company = "Cedar";
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        leads: [{ lead_id: `lead-${company}`, name: `Lead of ${company}` }],
        total: 1,
        next_offset: null,
      }),
    ),
  );
  const names = async () =>
    (await readTileList("/leads?view=to_call&step=new")).rows.map(
      (row) => row.name,
    );
  expect(await names()).toEqual(["Lead of Cedar"]);
  company = "Maple";
  expect(await names()).toEqual(["Lead of Cedar"]);
  announceWorkspaceChange("leaving");
  announceWorkspaceChange("arrived");
  expect(await names()).toEqual(["Lead of Maple"]);
  vi.unstubAllGlobals();
});
