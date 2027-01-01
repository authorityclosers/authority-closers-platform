// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OrganisationView } from "../organisation/organisation-view";
import { WorkspaceAccessProvider } from "../workspace-access";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.mock("./invites-store", async (original) => ({
  ...(await original<typeof import("./invites-store")>()),
  useInvites: () => ({ ready: true, live: true, invites: [] }),
}));

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(null, { status: 404 })),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.documentElement.removeAttribute("data-sx-app");
  document.documentElement.removeAttribute("data-sx-company");
});

async function open(ua: string) {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(ua);
  await act(async () =>
    root.render(
      <WorkspaceAccessProvider
        value={{
          authenticated: true,
          status: "ready",
          retry: vi.fn(),
          context: {
            personId: "person",
            sessionId: "session",
            tenantId: "personal",
          },
          workspaces: [
            {
              tenant_id: "personal",
              kind: "personal",
              name: "Personal",
              role: null,
              sales_xray_enabled: true,
            },
          ],
        }}
      >
        <OrganisationView />
      </WorkspaceAccessProvider>,
    ),
  );
}

const action = (name: string) =>
  document.querySelector<HTMLButtonElement>(`[data-sx-feature="${name}"]`);
const pageAction = "org_organisation_create_an_organisation";
const menuAction = "shell_workspace_picker_create_an_organisation";

for (const ua of [
  "Browser",
  "Android SalesXrayApp/1.0.218",
  "iPhone SalesXrayApp/0.3",
]) {
  it.each(["menu", "page"])(
    "opens the company form from the %s on " + ua,
    async (source) => {
      await open(ua);
      if (source === "menu") {
        const trigger = host.querySelector<HTMLButtonElement>(
          "header button[aria-label*='Switch workspace']",
        );
        expect(trigger).toBeTruthy();
        await act(async () => trigger!.click());
      }
      const create = action(source === "menu" ? menuAction : pageAction);
      expect(create).toBeTruthy();
      await act(async () => create!.click());
      await vi.waitFor(() =>
        expect(action("shell_create_organisation_name")).toBeTruthy(),
      );
    },
  );
}
it("offers neither creation action in the company app", async () => {
  await open("Android SalesXrayApp/2 SalesXrayCompany/1");
  expect(action(pageAction)).toBeNull();
  expect(
    host.querySelector("header button[aria-label*='Switch workspace']"),
  ).toBeNull();
  expect(action(menuAction)).toBeNull();
});
