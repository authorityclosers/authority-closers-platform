// Changes that wait on the phone, in the real frame, when the person moves to
// another company: they stay with the company they were made for.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  keptAccess,
  LAST_ACCESS_KEY,
  startAgainForTests,
} from "../last-access";
import { addOwnTask } from "../leads/leads-client";
import { dismissNotice, notify } from "../notice-center";
import type { SalesXrayWorkspaceChoices } from "../sales-xray-workspaces";
import { updateShellState } from "../shell/shell-store";
import { StandaloneStudio } from "../standalone-studio";
import { useWorkspaceAccess } from "../workspace-access";
import { resetWrites, unsentWrites } from "./write-queue";

vi.mock("next/navigation", () => ({
  usePathname: () => "/analysis/new",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("../profile-menu", () => ({ ProfileMenu: () => null }));
vi.mock("../notice-center", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../notice-center")>()),
  notify: vi.fn(),
  dismissNotice: vi.fn(),
}));
vi.mock("../capture-setup/recording-check", () => ({
  RecordingLine: () => null,
}));
(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const company = (tenant_id: string, name: string) =>
  ({
    tenant_id,
    kind: "organisation",
    name,
    role: "owner",
    sales_xray_enabled: true,
  }) as const;
const ONE = company("org-one", "Cedar Homes");
const TWO = company("org-two", "Maple Homes");
const JOINED = company("org-joined", "Birch Homes");

let root: Root;
let host: HTMLDivElement;
let directory: SalesXrayWorkspaceChoices;
let person: string;
let accountReads: number;
let busy: boolean;
let slowCheck: number;
let slowSave: number;
/** What today's server files, and where: the session's company, whatever the
 *  change says about its own. */
let filed: string[];

function Shown() {
  const access = useWorkspaceAccess();
  return (
    <div data-shown={access?.context?.tenantId}>
      <button data-joined onClick={() => access?.switched?.(JOINED.tenant_id)}>
        Joined
      </button>
    </div>
  );
}
const pause = (ms: number) =>
  act(async () => {
    await new Promise((done) => setTimeout(done, ms));
  });

beforeEach(() => {
  window.localStorage.clear();
  resetWrites();
  startAgainForTests();
  filed = [];
  busy = true;
  slowCheck = 0;
  slowSave = 0;
  host = document.createElement("div");
  document.body.append(host);
  person = "person-id";
  accountReads = 0;
  directory = { selected_tenant_id: ONE.tenant_id, workspaces: [ONE, TWO] };
  updateShellState({
    selectedTenantId: null,
    selectedTenantAccountKey: null,
    recentCalls: [],
    recentCallsContextKey: null,
  });
  const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      if (path === "/v1/me/workspaces") {
        accountReads += 1;
        return Response.json({
          person_id: person,
          session_id: "session-id",
          selected_tenant_id: "operations-id",
          workspaces: [{ tenant_id: "operations-id", name: "Operations" }],
        });
      }
      if (path === "/v1/me/sales-xray-workspaces") {
        const now = directory;
        if (slowCheck) await wait(slowCheck);
        return Response.json(now);
      }
      if (path === "/v1/context") {
        const tenantId = JSON.parse(init!.body as string).tenant_id;
        directory = { ...directory, selected_tenant_id: tenantId };
        return Response.json({ tenant_id: tenantId });
      }
      if (path === "/v1/lead-desk/tasks" && init?.method === "POST") {
        if (busy) return Response.json({}, { status: 503 });
        // A change made in another workspace than the session's waits (sender.py).
        const who = new Headers(init.headers).get("x-lead-desk-sender");
        if (who && who !== `${person}:${directory.selected_tenant_id}`)
          return Response.json({}, { status: 425 });
        const into = directory.selected_tenant_id;
        if (slowSave) await wait(slowSave);
        const { title } = JSON.parse(init.body as string) as { title: string };
        filed.push(`${title} in ${into}`);
        return Response.json({ task_id: "t", status: "open" });
      }
      return Response.json({}, { status: 404 });
    }),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  resetWrites();
  startAgainForTests();
  vi.unstubAllGlobals();
});

async function open() {
  root = createRoot(host);
  await act(async () =>
    root.render(
      <StandaloneStudio>
        <Shown />
      </StandaloneStudio>,
    ),
  );
}
async function close() {
  await act(async () => root.unmount());
  startAgainForTests();
}
const shown = () =>
  host.querySelector("[data-shown]")?.getAttribute("data-shown") ?? null;
async function moveTo(name: string, from: string) {
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>(
        `button[aria-label="Current workspace: ${from}"]`,
      )!
      .click(),
  );
  const row = [
    ...host.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'),
  ].find((el) => el.textContent?.includes(name))!;
  await act(async () => row.click());
}
const task = (title: string) =>
  act(async () => {
    await addOwnTask({
      kind: "other" as never,
      title,
      starts_at: new Date(Date.now() + 3_600_000).toISOString(),
    }).catch(() => undefined);
  });

it("keeps a waiting task for its company over a switch and the next start, and sends it on the return", async () => {
  await open();
  await pause(20);
  await task("Ring the bank");
  await moveTo(TWO.name, ONE.name);
  await pause(700);
  expect(shown()).toBe(TWO.tenant_id);
  expect(keptAccess()?.selected_tenant_id).toBe(TWO.tenant_id);

  // The app is closed and opened again; its check takes a moment.
  await close();
  busy = false;
  slowCheck = 150;
  await open();
  expect(shown()).toBe(TWO.tenant_id);
  await pause(400);
  expect(filed).toEqual([]);

  slowCheck = 0;
  await moveTo(ONE.name, TWO.name);
  await pause(700);
  expect(shown()).toBe(ONE.tenant_id);
  expect(filed).toEqual([`Ring the bank in ${ONE.tenant_id}`]);
}, 15_000);

it("stops sending at the tap on another company", async () => {
  await open();
  await pause(20);
  for (const title of ["First", "Second", "Third"]) await task(title);
  busy = false;
  slowSave = 300;
  await act(async () => {
    window.dispatchEvent(new Event("online"));
  });
  await pause(60);
  await moveTo(TWO.name, ONE.name);
  await pause(1_500);
  expect(shown()).toBe(TWO.tenant_id);
  expect(filed).toEqual([`First in ${ONE.tenant_id}`]);
}, 15_000);

it("shows the company tapped while the start's own check was still out", async () => {
  await open();
  await pause(20);
  await close();
  slowCheck = 900;
  await open();
  expect(shown()).toBe(ONE.tenant_id);
  await moveTo(TWO.name, ONE.name);
  await pause(600);
  expect(shown()).toBe(TWO.tenant_id);
  await pause(1_200);
  expect(shown()).toBe(TWO.tenant_id);
}, 15_000);

it("reads the account again for a company just joined", async () => {
  await open();
  await pause(20);
  directory = {
    selected_tenant_id: JOINED.tenant_id,
    workspaces: [ONE, TWO, JOINED],
  };
  await act(async () =>
    host.querySelector<HTMLButtonElement>("[data-joined]")!.click(),
  );
  await pause(20);
  expect(shown()).toBe(JOINED.tenant_id);
  expect(keptAccess()?.selected_tenant_id).toBe(JOINED.tenant_id);
});

/** Another tab of this browser kept what it confirmed. */
const keptElsewhere = (change: object, heard = true) =>
  act(async () => {
    const kept = JSON.parse(window.localStorage.getItem(LAST_ACCESS_KEY)!);
    const newValue = JSON.stringify({
      ...kept,
      choices: { ...kept.choices, ...change },
    });
    window.localStorage.setItem(LAST_ACCESS_KEY, newValue);
    if (heard)
      window.dispatchEvent(
        new StorageEvent("storage", { key: LAST_ACCESS_KEY, newValue }),
      );
  });

it("follows another tab to its company, so what is saved here is filed there", async () => {
  await open();
  await pause(20);
  busy = false;
  directory = { ...directory, selected_tenant_id: TWO.tenant_id };
  await keptElsewhere({ selected_tenant_id: TWO.tenant_id });
  await pause(20);
  expect(shown()).toBe(TWO.tenant_id);
  await task("Ring the bank");
  expect(filed).toEqual([`Ring the bank in ${TWO.tenant_id}`]);
}, 15_000);

it("reads the account again when somebody else signed in in another tab", async () => {
  await open();
  await pause(20);
  person = "another-person";
  directory = { selected_tenant_id: ONE.tenant_id, workspaces: [ONE] };
  const before = accountReads;
  await keptElsewhere({ person_id: person });
  await pause(20);
  expect(accountReads).toBe(before + 1);
  expect(keptAccess()?.person_id).toBe(person);
  expect(shown()).toBe(ONE.tenant_id);
}, 15_000);

it("follows another tab once this one is looked at again, when it heard nothing", async () => {
  await open();
  await pause(20);
  busy = false;
  directory = { ...directory, selected_tenant_id: TWO.tenant_id };
  await keptElsewhere({ selected_tenant_id: TWO.tenant_id }, false);
  expect(shown()).toBe(ONE.tenant_id);
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await pause(20);
  expect(shown()).toBe(TWO.tenant_id);
  await task("Ring the bank");
  expect(filed).toEqual([`Ring the bank in ${TWO.tenant_id}`]);
}, 15_000);

it("stays with the session's company when another tab writes down an older one", async () => {
  await open();
  await pause(20);
  await moveTo(TWO.name, ONE.name);
  await vi.waitFor(() => expect(shown()).toBe(TWO.tenant_id), 3_000);
  busy = false;
  await keptElsewhere({ selected_tenant_id: ONE.tenant_id });
  await pause(20);
  expect(shown()).toBe(TWO.tenant_id);
  expect(keptAccess()?.selected_tenant_id).toBe(TWO.tenant_id);
  await task("Ring the bank");
  expect(filed).toEqual([`Ring the bank in ${TWO.tenant_id}`]);
}, 15_000);

it("opens the company tapped when only the answer to the switch was lost", async () => {
  await open();
  await pause(20);
  busy = false;
  const server = globalThis.fetch;
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    const answer = await server(path, init);
    if (path === "/v1/context") throw new TypeError("Failed to fetch");
    return answer;
  });
  vi.mocked(dismissNotice).mockClear();
  await moveTo(TWO.name, ONE.name);
  // It is asked four times in some four seconds first (select-workspace.ts).
  await vi.waitFor(() => expect(shown()).toBe(TWO.tenant_id), 9_000);
  // The corner no longer says that it failed.
  expect(vi.mocked(notify).mock.calls.at(-1)?.[0].id).toBe("workspace-switch");
  expect(dismissNotice).toHaveBeenCalledWith("workspace-switch");
  await task("Ring the bank");
  expect(filed).toEqual([`Ring the bank in ${TWO.tenant_id}`]);
}, 15_000);

it("asks where the session is once a change comes back as another company's, and files it on the return", async () => {
  await open();
  await pause(20);
  busy = false;
  // Moved with no word of it here: another browser window, a lost answer.
  directory = { ...directory, selected_tenant_id: TWO.tenant_id };
  await task("Ring the bank");
  await vi.waitFor(() => expect(shown()).toBe(TWO.tenant_id), 3_000);
  expect(filed).toEqual([]);
  expect(unsentWrites()).toEqual([]);
  await moveTo(ONE.name, TWO.name);
  await vi.waitFor(
    () => expect(filed).toEqual([`Ring the bank in ${ONE.tenant_id}`]),
    5_000,
  );
}, 15_000);
