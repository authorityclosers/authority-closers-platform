import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & {
    href: string;
    children: React.ReactNode;
  }) => (
    <a {...props} href={href}>
      {children}
    </a>
  ),
}));
// The page the switch starts from (no App Router in a unit test).
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  usePathname: () => path,
}));
let path = "/calls";
const felt = vi.fn();
vi.mock("../ui/haptics", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  haptic: (kind: string) => felt(kind),
  tick: () => felt("tap"),
}));
const notify = vi.fn();
vi.mock("../notice-center", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  notify: (notice: unknown) => notify(notice),
}));

import { AcquisitionShell } from "../acquisition-shell";
import type { Notice } from "../notice-center";
import { SELECT_WORKSPACE_EVENT } from "../call-ownership";
import { WorkspaceAccessProvider } from "../workspace-access";
import { justArrived, workspaceGeneration } from "../workspace-change";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// Owner, 25 Oct 2026 (Admin #17): switching organisation "feels slow". The
// tap answers at once; a confirmed switch lands in place, without reloading
// (29 Oct 2026); a switch that fails puts the old workspace back.

let root: Root;
let host: HTMLDivElement;
let contextReply: (value: Response | Error) => void = () => undefined;
const switched = vi.fn();

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: RequestInfo | URL) =>
      String(url) === "/v1/context"
        ? new Promise<Response>((resolve, reject) => {
            contextReply = (value) =>
              value instanceof Error ? reject(value) : resolve(value);
          })
        : // Every other read stays on its way: this test is about the switch.
          new Promise<Response>(() => undefined),
    ),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  felt.mockClear();
  notify.mockClear();
  switched.mockClear();
  sessionStorage.clear();
  path = "/calls";
});

// The phone header's workspace line (as the shell's navigation test reads it).
// The bar's workspace name, whole (Home's bar shows it on two lines).
const shown = () =>
  host
    .querySelector("header [data-home-name]")
    ?.getAttribute("title")
    ?.replace("Workspace: ", "");

const render = () =>
  act(async () =>
    root.render(
      <WorkspaceAccessProvider
        value={{
          status: "ready",
          authenticated: true,
          context: { personId: "p", sessionId: "s", tenantId: "org-one" },
          workspaces: [
            {
              tenant_id: "org-one",
              kind: "organisation",
              name: "Cedar Studio",
              role: "owner",
              sales_xray_enabled: true,
            },
            {
              tenant_id: "org-two",
              kind: "organisation",
              name: "Fictional Traders",
              role: "owner",
              sales_xray_enabled: true,
              logo_url: "/v1/me/sales-xray-workspaces/org-two/logo/1",
            },
            {
              tenant_id: "own",
              kind: "personal",
              name: "Personal",
              role: null,
              sales_xray_enabled: true,
            },
          ],
          retry: () => {},
          switched,
        }}
      >
        <AcquisitionShell authenticated active="calls">
          <p>Calls</p>
        </AcquisitionShell>
      </WorkspaceAccessProvider>,
    ),
  );

const choose = (tenantId: string) =>
  act(async () => {
    window.dispatchEvent(
      new CustomEvent(SELECT_WORKSPACE_EVENT, { detail: tenantId }),
    );
  });

it("answers a workspace tap at once: a haptic, the new name, the page's outline", async () => {
  await render();
  expect(shown()).toBe("Cedar Studio");
  await choose("org-two");
  // Before the server has answered.
  expect(felt).toHaveBeenCalledWith("tap");
  expect(shown()).toBe("Fictional Traders");
  expect(host.querySelector("[data-standing-in]")).not.toBeNull();
  expect(fetch).toHaveBeenCalledWith(
    "/v1/context",
    expect.objectContaining({ method: "POST" }),
  );
});

// 27 Dec 2026: the team's outline, Team/Me and all, stood under "Personal".
it("outlines the tapped workspace's own Home", async () => {
  path = "/dashboard";
  // A phone's.
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  await render();
  await choose("org-two");
  // The outline's code comes on its own.
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(host.querySelector('[data-mode="team"]')).not.toBeNull();
  }, 4000);
  await act(async () => root.unmount());
  root = createRoot(host);
  await render();
  await choose("own");
  expect(host.querySelector('[aria-label="Loading Home"]')).not.toBeNull();
  expect(host.querySelector("[data-mode]")).toBeNull();
});

/** The answer to each try, in order; the pauses between them pass. */
async function answers(...values: (Response | Error)[]) {
  for (const value of values)
    await act(async () => {
      contextReply(value);
      await vi.advanceTimersByTimeAsync(3000);
    });
}
const posts = () =>
  vi.mocked(fetch).mock.calls.filter(([url]) => String(url) === "/v1/context")
    .length;

it("asks again by itself after a busy moment, and lands without a word", async () => {
  vi.useFakeTimers();
  await render();
  await choose("org-two");
  await answers(
    new Response(null, { status: 503 }),
    new TypeError("the line dropped"),
    Response.json({ tenant_id: "org-two" }),
  );
  expect(posts()).toBe(3);
  expect(switched).toHaveBeenCalledWith("org-two");
  expect(notify).not.toHaveBeenCalledWith(
    expect.objectContaining({ tone: "error" }),
  );
  vi.useRealTimers();
});

it("puts the old workspace back when it never answers, and says what to do", async () => {
  vi.useFakeTimers();
  await render();
  await choose("org-two");
  const down = () => new Response(null, { status: 503 });
  await answers(down(), down(), down(), down());
  expect(posts()).toBe(4);
  expect(shown()).toBe("Cedar Studio");
  expect(host.querySelector("[data-standing-in]")).toBeNull();
  expect(felt).toHaveBeenLastCalledWith("error");
  const said = notify.mock.lastCall![0] as Notice;
  expect(said).toMatchObject({
    tone: "error",
    title: "Fictional Traders didn’t open",
    action: { label: "Try again" },
  });
  expect(sessionStorage.getItem("sx-switch-timing")).toBeNull();
  // Its one tap asks again.
  await act(async () => said.action!.run());
  expect(posts()).toBe(5);
  vi.useRealTimers();
});

it("says it is offline, and goes on by itself once the line is back", async () => {
  await render();
  const line = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  await choose("org-two");
  await act(async () => contextReply(new TypeError("offline")));
  expect(notify).toHaveBeenCalledWith(
    // The app's own line gives it its place: said once.
    expect.objectContaining({ id: "offline", title: "No internet" }),
  );
  expect(posts()).toBe(1);
  line.mockRestore();
  await act(async () => window.dispatchEvent(new Event("online")));
  expect(posts()).toBe(2);
  expect(shown()).toBe("Fictional Traders");
});

it("says so when the person is no longer in it, without asking again", async () => {
  await render();
  await choose("org-two");
  await act(async () => contextReply(new Response(null, { status: 403 })));
  expect(posts()).toBe(1);
  expect(shown()).toBe("Cedar Studio");
  expect(notify).toHaveBeenCalledWith(
    expect.objectContaining({ title: "Fictional Traders is not open to you" }),
  );
});

it("lands in place once the server confirms: no reload, the new frame, the old answers dropped", async () => {
  await render();
  const before = workspaceGeneration();
  await choose("org-two");
  // The tap already let go of the old workspace's answers.
  expect(workspaceGeneration()).toBe(before + 1);
  expect(switched).not.toHaveBeenCalled();
  await act(async () => {
    contextReply(Response.json({ tenant_id: "org-two" }));
    // The list slides away before the workspace lands.
    await new Promise((resolve) => setTimeout(resolve, 400));
  });
  expect(switched).toHaveBeenCalledWith("org-two");
  expect(workspaceGeneration()).toBe(before + 2);
  expect(justArrived()).toBe(true);
  expect(notify).not.toHaveBeenCalled();
});

it("never lands a workspace the server did not select", async () => {
  await render();
  await choose("org-two");
  await act(async () => {
    contextReply(Response.json({ tenant_id: "org-one" }));
    await new Promise((resolve) => setTimeout(resolve, 400));
  });
  expect(switched).not.toHaveBeenCalled();
  expect(shown()).toBe("Cedar Studio");
  expect(notify).toHaveBeenCalledWith(
    expect.objectContaining({ title: "Fictional Traders is not open to you" }),
  );
});

// Owner bug #50: the organisation's own tile sits beside its name in the top
// bar, its initials until it has a logo, and the tapped one shows at once.
it("shows the organisation's tile beside its name, the tapped one's logo at once", async () => {
  await render();
  const mark = () => host.querySelector("header [data-size='xs']");
  expect(mark()?.textContent).toBe("CS");
  await choose("org-two");
  expect(mark()?.querySelector("img")?.getAttribute("src")).toBe(
    "/v1/me/sales-xray-workspaces/org-two/logo/1",
  );
});
