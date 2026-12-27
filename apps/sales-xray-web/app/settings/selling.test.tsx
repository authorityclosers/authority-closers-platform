import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import { readMe, type Desk } from "../leads/leads-client";
import {
  WorkspaceAccessContext,
  type WorkspaceAccessValue,
} from "../workspace-access";
import { RowsOnDesk } from "./phone-rows";
import { SellingSettings } from "./selling";

vi.mock("../leads/leads-client", () => ({ readMe: vi.fn() }));
vi.mock("../call-ai/call-ai-client", () => ({
  readCallAi: vi.fn(async () => {
    throw new Error("offline");
  }),
}));
vi.mock("../leads/native-phone", async (original) => ({
  ...(await original<typeof import("../leads/native-phone")>()),
  inPhoneApp: () => true,
}));
vi.mock("../leads/alerts-card", () => ({ AlertsCard: () => null }));
vi.mock("../leads/phone-log-card", () => ({ PhoneLogCard: () => null }));
vi.mock("../leads/taking-switch", () => ({ TakingSwitch: () => null }));
vi.mock("./company-calling", () => ({ CompanyCallingPanel: () => null }));

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let host: HTMLDivElement;

async function render(manager: boolean) {
  vi.mocked(readMe).mockResolvedValue({
    person_id: "person",
    name: "Asha Fictional",
    role: manager ? "owner" : "member",
    can_manage: manager,
    taking_leads: true,
  } as Desk["me"]);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root?.render(
      <RowsOnDesk>
        <SellingSettings />
      </RowsOnDesk>,
    );
  });
}

afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
  vi.clearAllMocks();
});

it("tells an owner where seller limits are set, with the way there", async () => {
  await render(true);
  // Phone personas ph1-37 (1 Nov 2026): "Leads → Team" doesn't exist.
  expect(host.textContent).not.toContain("Leads → Team");
  // A green row by the name of the page it opens, not a breadcrumb link (v1.96).
  expect(host.textContent).not.toContain("Leads setup → Lead rules");
  const link = host.querySelector<HTMLAnchorElement>(
    'a[href="/settings/lead-rules"]',
  );
  expect(link?.textContent).toBe("Who gets new leads");
});

it("tells a seller their owner or admin sets them, with no path they can't open", async () => {
  await render(false);
  expect(host.textContent).toContain(
    "Your areas and lead limitYour owner or admin sets these",
  );
  expect(host.querySelector('a[href^="/organisation"]')).toBeNull();
});

it("opens the one setup panel from Phone setup's row, from the top", async () => {
  await render(false);
  const asked: unknown[] = [];
  const listen = (event: Event) =>
    asked.push((event as CustomEvent<unknown>).detail);
  window.addEventListener("sx-permissions-open", listen);
  const button = [...host.querySelectorAll("button")].find((item) =>
    item.textContent?.startsWith("Phone setup"),
  );
  await act(async () => button?.click());
  window.removeEventListener("sx-permissions-open", listen);
  // From the top, never at a step: one permission a screen (owner, 12 Dec 2026).
  expect(asked).toEqual([{ step: undefined }]);
});

/** The lead desk read fails (a 502), inside the given workspace (or none known). */
async function renderFailed(kind: "personal" | "organisation" | null) {
  vi.mocked(readMe).mockRejectedValue(new Error("502"));
  const access: WorkspaceAccessValue | null = kind
    ? {
        status: "ready",
        authenticated: true,
        workspaces: [
          {
            tenant_id: "tenant",
            kind,
            name: "Fictional Homes",
            role: null,
            sales_xray_enabled: true,
          },
        ],
        context: {
          personId: "person",
          sessionId: "session",
          tenantId: "tenant",
        },
        retry: () => undefined,
      }
    : null;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root?.render(
      <WorkspaceAccessContext.Provider value={access}>
        <SellingSettings />
      </WorkspaceAccessContext.Provider>,
    );
  });
}

it("says the settings didn't load on a 502, even before the workspace is known", async () => {
  await renderFailed(null);
  expect(host.textContent).toContain("Your selling settings didn't load");
  expect(host.textContent).not.toContain("Leads work inside an organisation");
});

it("says the settings didn't load on a 502 in an organisation", async () => {
  await renderFailed("organisation");
  expect(host.textContent).toContain("Your selling settings didn't load");
});

it("sends a personal workspace to its organisation for leads", async () => {
  await renderFailed("personal");
  expect(host.textContent).toContain("Leads work inside an organisation");
  expect(host.textContent).not.toContain("didn't load");
});
