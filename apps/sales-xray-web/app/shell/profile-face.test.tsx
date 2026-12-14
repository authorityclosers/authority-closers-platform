import { act } from "react";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";

import { HomeHello } from "../dashboard/home-hello";
import { WorkspaceAccessProvider } from "../workspace-access";
import { invalidateShellProfile, useShellProfile } from "./profile-store";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const profile = {
  name: "Morgan Lee",
  email: "morgan@example.test",
  photo_url: "/v1/me/sales-xray-profile/photo",
  phone_number_e164: null,
  phone_verified: false,
  profile_complete: false,
  revision: 0,
};

afterEach(() => {
  invalidateShellProfile();
  vi.unstubAllGlobals();
});

function Face({ id, keep }: { id: string; keep: boolean }) {
  return <p data-face={id}>{useShellProfile(true, true, keep)?.name}</p>;
}

const host = document.createElement("div");
const shown = (id: string) =>
  host.querySelector(`[data-face="${id}"]`)?.textContent || null;

const frame = (tenantId: string) => (
  <WorkspaceAccessProvider
    value={{
      status: "ready",
      authenticated: true,
      context: { personId: "p", sessionId: "s", tenantId },
      retry: () => {},
    }}
  >
    <Face id="frame" keep />
    <Face id="form" keep={false} />
  </WorkspaceAccessProvider>
);

const settle = () =>
  act(async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
  });

it("hydrates Home's greeting after the shell has already read the profile", async () => {
  const greeting = (
    <WorkspaceAccessProvider
      value={{
        status: "ready",
        authenticated: true,
        context: { personId: "p", sessionId: "s", tenantId: "one" },
        retry: () => {},
      }}
    >
      <HomeHello />
    </WorkspaceAccessProvider>
  );
  const page = document.createElement("div");
  page.innerHTML = renderToString(greeting);
  const serverGreeting = page.querySelector("[data-home-hello]");
  expect(serverGreeting?.textContent?.trim()).toBe("");

  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ ...profile, photo_url: null }));
  vi.stubGlobal("fetch", fetcher);
  const shell = createRoot(host);
  let home: Root | undefined;
  try {
    await act(async () => shell.render(frame("one")));
    expect(shown("frame")).toBe("Morgan Lee");

    const onRecoverableError = vi.fn();
    await act(async () => {
      home = hydrateRoot(page, greeting, { onRecoverableError });
    });
    expect(onRecoverableError).not.toHaveBeenCalled();
    expect(page.querySelector("[data-home-hello]")).toBe(serverGreeting);
    expect(serverGreeting?.textContent).toContain(", Morgan");
    expect(fetcher).toHaveBeenCalledOnce();
  } finally {
    await act(async () => {
      home?.unmount();
      shell.unmount();
    });
  }
});

// Owner bugs #17 and #50 (29 Oct 2026): a workspace switch lands in place, so
// the frame keeps your own face and name while the new workspace's profile is
// read; anything else waits for that read.
it("keeps your face in the frame while another workspace's profile is read", async () => {
  let answer!: (response: Response) => void;
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(Response.json(profile))
      .mockImplementationOnce(
        () =>
          new Promise<Response>((done) => {
            answer = done;
          }),
      ),
  );
  const root = createRoot(host);
  await act(async () => root.render(frame("one")));
  await settle();
  expect(shown("frame")).toBe("Morgan Lee");
  await act(async () => root.render(frame("two")));
  expect(shown("frame")).toBe("Morgan Lee");
  expect(shown("form")).toBeNull();
  await act(async () =>
    answer(Response.json({ ...profile, name: "Morgan Lee Rivera" })),
  );
  await settle();
  expect(shown("frame")).toBe("Morgan Lee Rivera");
  expect(shown("form")).toBe("Morgan Lee Rivera");
  await act(async () => root.unmount());
});

it("forgets your face when you sign out", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockImplementation(() => Promise.resolve(Response.json(profile))),
  );
  const root = createRoot(host);
  await act(async () => root.render(frame("one")));
  await settle();
  expect(shown("frame")).toBe("Morgan Lee");
  invalidateShellProfile();
  vi.stubGlobal(
    "fetch",
    vi.fn().mockImplementation(() => new Promise<Response>(() => undefined)),
  );
  await act(async () => root.render(frame("two")));
  expect(shown("frame")).toBeNull();
  await act(async () => root.unmount());
});
