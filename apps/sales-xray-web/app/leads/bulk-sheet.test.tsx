// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const notices = vi.hoisted(() => [] as { title?: string; tone?: string }[]);
vi.mock("../notice-center", () => ({
  notify: (notice: { title?: string; tone?: string }) => notices.push(notice),
}));

import { resetBackCloseForTests } from "../ui/back-close";
import { BulkSheet } from "./bulk-sheet";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let sent: { url: string; body: Record<string, unknown> | undefined }[];
let templatesAt: "some" | "none" = "some";
let cost: { rupees: number; left: number | null; fits: boolean } | undefined;
let sendFails = 0;
let unsure = 0;
let statusFails = 0;
const SELLER = "00000000-0000-4000-8000-000000000002";

beforeEach(() => {
  notices.length = 0;
  sent = [];
  templatesAt = "some";
  cost = undefined;
  sendFails = 0;
  unsure = 0;
  statusFails = 0;
  localStorage.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      sent.push({
        url,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      if (url === "/v1/lead-desk/team")
        return Response.json({
          reps: [
            {
              person_id: SELLER,
              name: "nisha example",
              open_leads: 12,
              available: true,
            },
          ],
        });
      if (url === "/v1/lead-desk/journey")
        return Response.json({
          stages: [
            { key: "new", label: "New enquiry", kind: "new", archived: false },
            {
              key: "not_connected",
              label: "Not connected",
              kind: "not_connected",
              archived: false,
            },
            {
              key: "counselled",
              label: "Counselled",
              kind: "follow_up",
              archived: false,
            },
          ],
        });
      if (url === "/v1/lead-desk/whatsapp/status" && statusFails-- > 0)
        return Response.json({ detail: "Bad gateway" }, { status: 502 });
      if (url === "/v1/lead-desk/whatsapp/status")
        return Response.json(
          templatesAt === "none"
            ? { numbers: [], templates: [] }
            : {
                numbers: [{ id: "n-1" }],
                templates: [
                  {
                    name: "welcome_lead",
                    language: "en",
                    status: "APPROVED",
                    text: "Hi {{1}}, thanks for your enquiry.",
                    parts: 1,
                  },
                  {
                    name: "site_visit",
                    language: "en",
                    status: "PENDING",
                    text: "Your visit is booked.",
                    parts: 0,
                  },
                ],
              },
        );
      if (url === "/v1/lead-desk/leads/bulk-whatsapp/preview")
        return Response.json({
          ready: 2,
          skipped: [
            {
              reason: "no_yes",
              words: "haven't said yes to WhatsApp",
              count: 1,
            },
          ],
          sent: 0,
          failed: 0,
          text: "Hi {name}, thanks for your enquiry.",
          limit: 100,
          cost,
        });
      if (url === "/v1/lead-desk/leads/bulk-whatsapp" && sendFails-- > 0)
        throw new TypeError("Failed to fetch");
      if (url === "/v1/lead-desk/leads/bulk-whatsapp")
        return Response.json({
          ready: 2,
          skipped: [],
          sent: 2 - unsure,
          failed: 0,
          unsure,
          text: "",
          limit: 100,
        });
      if (url === "/v1/lead-desk/leads/bulk")
        return Response.json({
          done: 2,
          skipped: 0,
          words: "2 leads moved to Counselled.",
        });
      return Response.json({ detail: "Not Found" }, { status: 404 });
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  resetBackCloseForTests();
  vi.unstubAllGlobals();
});

async function flush() {
  await act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  });
}
const press = (text: string) =>
  [...document.querySelectorAll("button")].find((button) =>
    button.textContent?.includes(text),
  )!;

it("gives the ticked leads to one person in one request", async () => {
  const done = vi.fn();
  await act(async () =>
    root.render(
      <BulkSheet
        open
        leadIds={["a", "b"]}
        pipeline={null}
        onClose={() => undefined}
        onDone={done}
      />,
    ),
  );
  await flush();
  const dialog = document.querySelector("dialog")!;
  expect(dialog.textContent).toContain("2 leads selected");
  // One pipeline: no pipeline move on offer.
  expect(dialog.textContent).not.toContain("Move to a pipeline");
  await act(async () => press("Give to a person").click());
  await flush();
  expect(dialog.textContent).toContain("Nisha Example");
  await act(async () => press("Nisha Example").click());
  await flush();
  const bulk = sent.find((item) => item.url === "/v1/lead-desk/leads/bulk");
  expect(bulk?.body).toMatchObject({
    action: "assign",
    person_id: SELLER,
    lead_ids: ["a", "b"],
  });
  expect(done).toHaveBeenCalled();
});

it("moves them to one of the stages, never to Not connected", async () => {
  await act(async () =>
    root.render(
      <BulkSheet
        open
        leadIds={["a", "b"]}
        pipeline={null}
        onClose={() => undefined}
        onDone={() => undefined}
      />,
    ),
  );
  await flush();
  await act(async () => press("Move to a stage").click());
  await flush();
  const dialog = document.querySelector("dialog")!;
  expect(dialog.textContent).toContain("Counselled");
  expect(dialog.textContent).not.toContain("Not connected");
  await act(async () => press("Counselled").click());
  await flush();
  expect(
    sent.find((item) => item.url === "/v1/lead-desk/leads/bulk")?.body,
  ).toMatchObject({ action: "stage", step: "counselled" });
  expect(notices).toEqual([
    expect.objectContaining({
      tone: "success",
      title: "2 leads moved to Counselled.",
    }),
  ]);
});

async function open() {
  await act(async () =>
    root.render(
      <BulkSheet
        open
        leadIds={["a", "b", "c"]}
        pipeline={null}
        onClose={() => undefined}
        onDone={() => undefined}
      />,
    ),
  );
  await flush();
  await act(async () => press("Send a WhatsApp message").click());
  await flush();
  return document.querySelector("dialog")!;
}

// Orchestrator, 22 Oct 2026: WhatsApp's rules for a template to many leads.
it("sends an approved template only after saying who gets it and who is skipped", async () => {
  const dialog = await open();
  expect(dialog.textContent).toContain("Welcome lead");
  expect(dialog.textContent).not.toContain("Site visit"); // not approved
  await act(async () => press("Welcome lead").click());
  // Each person's name goes in by itself: nothing to fill, and no code words.
  expect(dialog.querySelector("input")).toBeNull();
  expect(dialog.textContent).toContain("Hi Asha, thanks for your enquiry.");
  expect(dialog.textContent).not.toContain("{name}");
  await act(async () => press("See who gets it").click());
  await flush();
  expect(dialog.textContent).toContain("2 people will get it");
  expect(dialog.textContent).toContain(
    "1 person won’t: haven't said yes to WhatsApp.",
  );
  expect(
    sent.some((item) => item.url === "/v1/lead-desk/leads/bulk-whatsapp"),
  ).toBe(false);
  await act(async () => press("Send to 2 people").click());
  await flush();
  const send = sent.find(
    (item) => item.url === "/v1/lead-desk/leads/bulk-whatsapp",
  );
  expect(send?.body).toMatchObject({
    leadIds: ["a", "b", "c"],
    template: "welcome_lead",
    language: "en",
    values: ["{name}"],
    confirm: 2,
  });
  expect(typeof send?.body?.commandId).toBe("string");
  expect(notices).toEqual([
    expect.objectContaining({ tone: "success", title: "Sent to 2 people" }),
  ]);
});

it("says what it costs, and doesn't start what the month has no room for", async () => {
  cost = { rupees: 2.04, left: 1.5, fits: false };
  const dialog = await open();
  await act(async () => press("Welcome lead").click());
  await act(async () => press("See who gets it").click());
  await flush();
  expect(dialog.textContent).toContain(
    "Costs about ₹3, but only ₹1 is left this month.",
  );
  expect((press("Send to 2 people") as HTMLButtonElement).disabled).toBe(true);
  // With room again the same button sends.
  cost = { rupees: 2.04, left: 90, fits: true };
  await act(async () => press("Change").click());
  await act(async () => press("Welcome lead").click());
  await act(async () => press("See who gets it").click());
  await flush();
  expect(dialog.textContent).toContain(
    "Costs about ₹3. ₹90 is left this month.",
  );
  expect((press("Send to 2 people") as HTMLButtonElement).disabled).toBe(false);
});

it("sends again under the same id when the connection broke", async () => {
  sendFails = 1;
  const dialog = await open();
  await act(async () => press("Welcome lead").click());
  await act(async () => press("See who gets it").click());
  await flush();
  await act(async () => press("Send to 2 people").click());
  await flush();
  expect(dialog.textContent).toContain("nobody gets it twice");
  expect(dialog.textContent).not.toContain("Nothing was sent");
  await act(async () => press("Send to 2 people").click());
  await flush();
  const ids = sent
    .filter((item) => item.url === "/v1/lead-desk/leads/bulk-whatsapp")
    .map((item) => item.body?.commandId);
  expect(ids).toHaveLength(2);
  expect(ids[0]).toBe(ids[1]);
});

const sendIds = () =>
  sent
    .filter((item) => item.url === "/v1/lead-desk/leads/bulk-whatsapp")
    .map((item) => item.body?.commandId);
const sendAll = async () => {
  await act(async () => press("Welcome lead").click());
  await act(async () => press("See who gets it").click());
  await flush();
  await act(async () => press("Send to 2 people").click());
  await flush();
};

it("knows an unfinished send again after the sheet was closed", async () => {
  sendFails = 1;
  await open();
  await sendAll();
  await act(async () => root.unmount());
  root = createRoot(host);
  await open();
  await sendAll();
  expect(sendIds()).toHaveLength(2);
  expect(sendIds()[0]).toBe(sendIds()[1]);
  // It went through: the same message to the same people is a new send now.
  await act(async () => root.unmount());
  root = createRoot(host);
  await open();
  await sendAll();
  expect(sendIds()[2]).not.toBe(sendIds()[1]);
});

it("never calls a message sent that nobody can vouch for", async () => {
  unsure = 1;
  await open();
  await sendAll();
  expect(notices).toEqual([
    expect.objectContaining({
      tone: "info",
      title: "Sent to 1 person",
      message: expect.stringContaining("1 person isn’t confirmed"),
    }),
  ]);
});

it("says that it couldn't load, not that nothing is approved", async () => {
  statusFails = 1;
  const dialog = await open();
  expect(dialog.textContent).not.toContain("No approved messages");
  expect(dialog.textContent).toContain("Couldn’t load your messages");
  await act(async () => press("Try again").click());
  await flush();
  expect(dialog.textContent).toContain("Welcome lead");
});

it("says how to start when no template is approved", async () => {
  templatesAt = "none";
  const dialog = await open();
  expect(dialog.textContent).toContain("No approved messages yet.");
});

it("lists nobody, never crashes, when the team reply has no people (radar 25 Nov 2026)", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({ schema: "lead-desk/1", leads: [], total: 0 }),
    ),
  );
  await act(async () =>
    root.render(
      <BulkSheet
        open
        leadIds={["a", "b"]}
        pipeline={null}
        onClose={() => undefined}
        onDone={() => undefined}
      />,
    ),
  );
  await flush();
  await act(async () => press("Give to a person").click());
  await flush();
  const dialog = document.querySelector("dialog")!;
  expect(dialog.textContent).toContain("Let the lead rules pick");
  expect(dialog.textContent).not.toContain("Loading your team");
});
