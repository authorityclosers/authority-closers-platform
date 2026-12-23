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

it("opens a lead and a tile's list over Home in the phone app too, where links end with a slash", async () => {
  const asked: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => {
      asked.push(path);
      return Response.json({
        leads: [{ lead_id: "lead-9", name: "Fictional Nine" }],
        total: 1,
        next_offset: null,
      });
    }),
  );
  act(() =>
    root.render(
      <HomeLeadHost me={null} onChanged={() => undefined}>
        <a href="/leads/?lead=lead-2">Bela</a>
        <a href="/leads/?view=follow_ups&step=new" data-card="due">
          <span>4</span>
          <span>Due today</span>
        </a>
        <a href="/leads/older/?lead=lead-3">Older</a>
      </HomeLeadHost>,
    ),
  );
  const [lead, tile, older] = host.querySelectorAll("a");
  const tap = async (link: Element) => {
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    // The link's own move, which Home takes over.
    host.addEventListener("click", (event) => event.preventDefault(), {
      once: true,
    });
    let taken = false;
    link.addEventListener("click", () => (taken = click.defaultPrevented), {
      once: true,
    });
    await act(async () => {
      link.dispatchEvent(click);
      await new Promise((done) => setTimeout(done));
    });
    return taken;
  };
  expect(await tap(older)).toBe(false);
  expect(host.querySelector("button")).toBeNull();
  expect(await tap(lead)).toBe(true);
  await vi.waitFor(() =>
    expect(host.querySelector("button")?.textContent).toBe("lead-2 open sheet"),
  );
  act(() => host.querySelector("button")?.click());
  expect(await tap(tile)).toBe(true);
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain("Fictional Nine"),
  );
  expect(document.body.textContent).toContain("Due today");
  expect(asked.some((path) => path.includes("view=follow_ups"))).toBe(true);
  vi.unstubAllGlobals();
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
