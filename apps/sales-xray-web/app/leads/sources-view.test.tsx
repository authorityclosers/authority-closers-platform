import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { SourceView } from "./leads-client";
import { appMessage } from "./other-sources";
import { googleLine, SourcesView, type GoogleAccount } from "./sources-view";

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams("tab=sources&google=connected"),
}));

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const account = (extra: Partial<GoogleAccount> = {}): GoogleAccount => ({
  customerId: "1012223333",
  name: "Rao Solar",
  active: true,
  test: false,
  received: 3,
  lastPulledAt: null,
  forms: 2,
  sending: 2,
  other: 0,
  ...extra,
});

let root: Root;
let host: HTMLDivElement;
let calls: { url: string; method: string }[];
let accounts: GoogleAccount[];
let configured: boolean;
let sources: SourceView[];

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

beforeEach(() => {
  calls = [];
  configured = true;
  sources = [];
  accounts = [account({ active: false, forms: null, sending: null })];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push({ url, method });
      if (url.endsWith("/google/status")) return json({ configured, accounts });
      if (url.endsWith("/google/accounts/1012223333") && method === "POST") {
        accounts = [account()];
        return json({ account: accounts[0], imported: 3 });
      }
      if (url.endsWith("/meta/status"))
        return json({ configured: false, pages: [] });
      if (url.endsWith("/lead-desk/sources") && method === "POST") {
        const asked = JSON.parse(String(init?.body));
        const made = {
          ...sheet({ source_id: "made-1", received: 0, sheet_url: null }),
          kind: asked.kind,
          label: asked.label,
          sheet_url: asked.sheet_url ?? null,
          endpoint:
            asked.kind === "webhook"
              ? "https://sx.example/v1/lead-desk/capture/made-1"
              : null,
        };
        sources = [...sources, made];
        return json({ ...made, token: "made-up-key" });
      }
      return json({ sources, meta: "not_configured" });
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const render = async () => {
  await act(async () =>
    root.render(
      <SourcesView sandbox={false} onChanged={() => {}} onImport={() => {}} />,
    ),
  );
};

const google = () => host.querySelector('[data-brand="google"]') as HTMLElement;

it("says where an account's leads come from in one line", () => {
  expect(googleLine(account())).toBe("3 leads · 2 forms send here instantly");
  expect(
    googleLine(account({ received: 1, forms: 3, sending: 1, other: 2 })),
  ).toBe("1 lead · 1 of 3 forms send here instantly");
  expect(googleLine(account({ forms: 0, sending: 0 }))).toBe(
    "3 leads · no lead forms yet",
  );
  expect(googleLine(account({ active: false }))).toBe(
    "Switched off: no new leads come in",
  );
});

it("connects with Google and turns an account on in one tap", async () => {
  await render();
  const tile = google();
  expect(tile.textContent).toContain(
    "Connected. Turn on the accounts you want leads from.",
  );
  const connect = tile.querySelector("a") as HTMLAnchorElement;
  expect(connect.getAttribute("href")).toBe("/v1/lead-desk/google/connect");
  expect(connect.textContent).toContain("Add an account");

  const turnOn = [...tile.querySelectorAll("button")].find(
    (button) => button.textContent === "Turn on",
  ) as HTMLButtonElement;
  await act(async () => turnOn.click());

  expect(calls).toContainEqual({
    url: "/v1/lead-desk/google/accounts/1012223333",
    method: "POST",
  });
  expect(tile.textContent).toContain("3 leads from the last 30 days came in.");
  expect(tile.textContent).toContain("2 forms send here instantly");
  expect(tile.textContent).toContain("Check now");
});

const tap = async (text: string, within: ParentNode = host) => {
  const button = [...within.querySelectorAll("button")].find(
    (item) => item.textContent?.trim() === text,
  );
  expect(button, text).toBeTruthy();
  await act(async () => button!.click());
};
const cardOf = (title: string) =>
  host.querySelector(`section[aria-label="${title}"]`) as HTMLElement;

it("offers the lead form by hand until signing in with Google is set up", async () => {
  configured = false;
  accounts = [];
  await render();
  expect(google().textContent).not.toContain("Coming soon");
  expect(google().querySelector("a")).toBeNull();
  await tap("Get the two values", google());
  expect(google().textContent).toContain("On, by hand");
  expect(google().textContent).toContain(
    "https://sx.example/v1/lead-desk/capture/made-1/google-ads",
  );
  expect(google().textContent).toContain("made-up-key");
});

it("connects the owner's own app in one tap, and says when its leads come", async () => {
  await render();
  const card = () => cardOf("Your own app or CRM");
  expect(card().textContent).toContain("Not connected");
  await tap("Connect", card());
  expect(card().textContent).toContain("Waiting for the first lead");
  // The key is there once, with one copy that says everything.
  expect(card().textContent).toContain("Copy for my developer or AI");
  const message = appMessage("https://sx.example/capture/x", "made-up-key");
  expect(message).toContain("POST https://sx.example/capture/x");
  expect(message).toContain("x-lead-desk-key: made-up-key");
  expect(card().querySelector("a")?.getAttribute("href")).toBe(
    "/settings/developers",
  );
  // A Google Ads form set up by hand is never counted as an app.
  expect(google().textContent).not.toContain("made-up-key");
});

it("says a connected app's last lead", async () => {
  sources = [
    sheet({
      source_id: "app-1",
      kind: "webhook",
      label: "Website form",
      endpoint: "https://sx.example/v1/lead-desk/capture/app-1",
      last_received_at: new Date(Date.now() - 5 * 60_000).toISOString(),
    }),
  ];
  await render();
  expect(cardOf("Your own app or CRM").textContent).toContain(
    "Connected, last lead",
  );
  expect(cardOf("Google Sheet").textContent).toContain("Not connected");
});

it("connects a Google Sheet from its own card", async () => {
  await render();
  const card = () => cardOf("Google Sheet");
  await tap("Connect", card());
  const save = () =>
    [...card().querySelectorAll("button")].find(
      (item) => item.textContent?.trim() === "Connect sheet",
    )!;
  expect(save().disabled).toBe(true);
  const input = card().querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, "https://docs.google.com/spreadsheets/d/made-up");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => save().click());
  expect(card().textContent).toContain("Connected");
  expect(card().querySelector("form")).toBeNull();
});

/** The app's SXPhone object: answers status (this app can open the browser) and openConnect. */
function fakePhone(sent: string[]) {
  const listeners: ((event: { data: unknown }) => void)[] = [];
  vi.stubGlobal("SXPhone", {
    addEventListener: (
      _: string,
      listener: (event: { data: unknown }) => void,
    ) => listeners.push(listener),
    postMessage: (data: string) => {
      const message = JSON.parse(data) as { id: string; method: string };
      sent.push(message.method);
      const result =
        message.method === "status" ? { connect: true } : { opened: true };
      queueMicrotask(() =>
        listeners.forEach((listener) =>
          listener({
            data: JSON.stringify({ id: message.id, ok: true, result }),
          }),
        ),
      );
    },
  });
}

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

it("in the Sales XRay app, Continue with Google opens in the phone's browser", async () => {
  const sent: string[] = [];
  fakePhone(sent);
  const plain = globalThis.fetch;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("/google/connect?")) {
        calls.push({ url: String(input), method: "GET" });
        return json({
          url: "https://accounts.google.com/o/oauth2/v2/auth?x=1",
        });
      }
      return plain(input, init);
    }),
  );
  await render();
  const link = google().querySelector("a") as HTMLAnchorElement;
  const click = new MouseEvent("click", { bubbles: true, cancelable: true });
  await act(async () => {
    link.dispatchEvent(click);
  });
  // The verifier's hash is worked out off the main thread: wait for it.
  for (let tries = 0; tries < 50 && !sent.includes("openConnect"); tries += 1)
    await settle();

  expect(click.defaultPrevented).toBe(true);
  expect(sent).toEqual(["status", "openConnect"]);
  expect(
    calls.some((call) =>
      call.url.startsWith("/v1/lead-desk/google/connect?app_challenge="),
    ),
  ).toBe(true);
});

it("finishes a Google Connect the app brought back to this page", async () => {
  window.localStorage.setItem(
    "sx.appConnect",
    JSON.stringify({
      provider: "google",
      verifier: "v".repeat(64),
      at: Date.now(),
    }),
  );
  window.history.replaceState(
    null,
    "",
    `/leads?tab=sources#connect=google&handoff=${"H".repeat(40)}`,
  );
  const plain = globalThis.fetch;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/google/app-complete")) {
        calls.push({ url: String(input), method: init?.method ?? "GET" });
        return json({ result: "noaccounts" });
      }
      return plain(input, init);
    }),
  );
  await render();
  await settle();

  expect(calls).toContainEqual({
    url: "/v1/lead-desk/google/app-complete",
    method: "POST",
  });
  expect(google().textContent).toContain(
    "That Google account has no Google Ads accounts.",
  );
  expect(window.location.hash).toBe("");
});

// Bug reports #7 and #8 (25 Oct 2026): another Facebook account, "App not active", a
// Page someone else runs.
it("explains connecting another Facebook account or Page", async () => {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { OtherAccountSteps } = await import("./sources-view");
  const html = renderToStaticMarkup(<OtherAccountSteps />);
  expect(html).toContain("App not active");
  // Bug report #8: a way to sign in with another account, not a dead end.
  expect(html).toContain("/v1/lead-desk/meta/connect?switch=1");
  expect(html).toContain("Add a Page again");
});

const sheet = (extra: Partial<SourceView> = {}): SourceView => ({
  source_id: "sheet-1",
  kind: "sheet",
  label: "Google Sheet",
  active: true,
  received: 4,
  last_received_at: null,
  endpoint: null,
  sheet_url: "https://docs.google.com/spreadsheets/d/made-up",
  token: null,
  problem: null,
  ...extra,
});

it("says on the sheet's own card why it can't be read", async () => {
  const share =
    "Sales XRay can't open this sheet. In Google Sheets, choose Share, then sync again.";
  sources = [sheet({ problem: share })];
  await render();
  const card = cardOf("Google Sheet");
  expect(card.textContent).toContain("Can't be read");
  expect(card.querySelector('[role="status"]')?.textContent).toBe(share);
});

it("a sheet that is switched off keeps its old words to itself", async () => {
  sources = [
    sheet(),
    sheet({ source_id: "sheet-2", active: false, problem: "Old words." }),
  ];
  await render();
  const card = cardOf("Google Sheet");
  expect(card.textContent).toContain("Connected");
  expect(card.textContent).not.toContain("Old words.");
});
