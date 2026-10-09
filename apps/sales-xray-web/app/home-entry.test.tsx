// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { HomeEntry } from "./home-entry";
import { ThemeProvider } from "./lightbox/theme-provider";

const { router } = vi.hoisted(() => ({ router: { replace: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
let fetchMock: ReturnType<typeof vi.fn>;
const identity = {
  person_id: "fictional-person",
  session_id: "fictional-session",
  selected_tenant_id: null,
  workspaces: [],
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });
const renderEntry = async () => {
  await act(async () =>
    root.render(
      <ThemeProvider controlEnabled>
        <HomeEntry />
      </ThemeProvider>,
    ),
  );
};

beforeEach(() => {
  window.localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  router.replace.mockClear();
  fetchMock = vi.fn().mockResolvedValue(json({}, 401));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("shows the public landing with working destinations for a signed-out visitor", async () => {
  await renderEntry();
  expect(host.querySelector("h1")?.textContent).toBe(
    "Good calls.Better insights.",
  );
  expect(host.querySelector('a[href="/analysis/new"]')?.textContent).toContain(
    "Analyse a call",
  );
  expect(host.querySelector('a[href="/login"]')?.textContent).toBe("Sign in");
  expect(host.querySelector('a[href="#sample-review"]')).not.toBeNull();
  expect(host.querySelector("#sample-review")?.textContent).toContain(
    "Illustrative example",
  );
  expect(host.querySelector("#how-it-works")).not.toBeNull();
  expect(host.textContent).not.toContain("Sign in to see your dashboard");
  expect(host.querySelector("aside, footer")).toBeNull();
  expect(router.replace).not.toHaveBeenCalled();
  expect(fetchMock.mock.calls[0][1]).toMatchObject({
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
  });
});

it("redirects to the dashboard only for a server-confirmed valid identity", async () => {
  fetchMock.mockResolvedValue(json(identity));
  await renderEntry();
  expect(router.replace).toHaveBeenCalledExactlyOnceWith("/dashboard");
});

it.each(["pending", "unavailable", "malformed"])(
  "keeps the public page usable when identity is %s",
  async (state) => {
    if (state === "pending") fetchMock.mockReturnValue(new Promise(() => {}));
    else if (state === "unavailable")
      fetchMock.mockRejectedValue(new Error("offline"));
    else fetchMock.mockResolvedValue(json({}));
    await renderEntry();
    expect(host.querySelector('a[href="/analysis/new"]')).not.toBeNull();
    expect(router.replace).not.toHaveBeenCalled();
  },
);

it("switches both ways and remembers the theme on remount", async () => {
  await renderEntry();
  await act(async () =>
    (
      host.querySelector(
        '[aria-label="Switch to dark mode"]',
      ) as HTMLButtonElement
    ).click(),
  );
  expect(document.documentElement.dataset.theme).toBe("dark");
  expect(window.localStorage.getItem("sales-xray:theme")).toBe("dark");
  await act(async () => root.render(null));
  await renderEntry();
  expect(
    host.querySelector('[aria-label="Switch to light mode"]'),
  ).not.toBeNull();
  await act(async () =>
    (
      host.querySelector(
        '[aria-label="Switch to light mode"]',
      ) as HTMLButtonElement
    ).click(),
  );
  expect(document.documentElement.dataset.theme).toBe("light");
});

it("ignores an identity response after navigating away", async () => {
  let resolve!: (response: Response) => void;
  fetchMock.mockReturnValue(
    new Promise<Response>((done) => {
      resolve = done;
    }),
  );
  await renderEntry();
  const signal = fetchMock.mock.calls[0][1].signal as AbortSignal;
  await act(async () => root.render(null));
  expect(signal.aborted).toBe(true);
  await act(async () => resolve(json(identity)));
  expect(router.replace).not.toHaveBeenCalled();
});
