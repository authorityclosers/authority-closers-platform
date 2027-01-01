// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const notify = vi.hoisted(() => vi.fn());
vi.mock("../notice-center", () => ({ notify }));

import { NotificationPrefs } from "./notification-prefs";
import { noPhoneWords } from "./notifications-client";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// Competitor teardown 26 (1 Nov 2026): one place for what reaches the phone.
const prefs = (manager: boolean) => ({
  new_enquiry: true,
  chats: true,
  ai_chats: true,
  follow_up_due: true,
  missed_follow_up: true,
  team_alerts: true,
  due_lead_minutes: 0,
  quiet: true,
  working_hours: "10:30 am–7:00 pm, Mon–Sat",
  manager,
  phones: 1,
});
const owner = {
  first_call: true,
  missed_call: true,
  no_follow_up: true,
  seller_idle: false,
  first_call_minutes: 15,
  first_call_by_target: false,
  work_hours: true,
  summary_days: [],
  phones: 1,
};

let host: HTMLDivElement, root: Root;
let sent: { method: string; path: string; body: unknown }[];
const serve = (manager: boolean) => {
  let mine: Record<string, unknown> = prefs(manager);
  let theirs: Record<string, unknown> = owner;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const body = init.body ? JSON.parse(String(init.body)) : null;
      sent.push({ method: init.method ?? "GET", path: input, body });
      if (input === "/v1/lead-desk/notifications/test")
        return new Response(
          JSON.stringify({ phones: 1, sent: 1, ready: true }),
        );
      if (input === "/v1/lead-desk/notifications")
        return new Response(JSON.stringify((mine = { ...mine, ...body })));
      return new Response(JSON.stringify((theirs = { ...theirs, ...body })));
    }),
  );
};
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  sent = [];
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  notify.mockClear();
});

const toggle = (label: string) =>
  [...host.querySelectorAll("label")]
    .find((row) => row.querySelector("b")?.textContent === label)
    ?.querySelector<HTMLInputElement>('[role="switch"]') ?? null;

it("shows a seller their own types, saves each, and times follow-ups", async () => {
  serve(false);
  await act(async () => root.render(<NotificationPrefs />));
  expect(toggle("New enquiry")).not.toBeNull();
  expect(toggle("Team alerts")).toBeNull();
  expect(toggle("Daily summary")).toBeNull();
  expect(host.querySelector("h2")!.textContent).toBe(
    "You hear about new enquiries, chats and follow-ups",
  );
  expect(host.textContent).toContain("Only 10:30 am–7:00 pm, Mon–Sat");
  await act(async () => toggle("Missed follow-up")!.click());
  expect(sent.at(-1)).toMatchObject({
    method: "PUT",
    path: "/v1/lead-desk/notifications",
    body: { missed_follow_up: false, due_lead_minutes: 0 },
  });
  const early = [...host.querySelectorAll('[role="radio"]')].find(
    (item) => item.textContent === "15 min before",
  ) as HTMLButtonElement;
  await act(async () => early.click());
  expect(sent.at(-1)?.body).toMatchObject({ due_lead_minutes: 15 });
  expect(early.getAttribute("aria-checked")).toBe("true");
});

it("gives owners team alerts and the summary, and sends a test", async () => {
  serve(true);
  await act(async () => root.render(<NotificationPrefs />));
  expect(toggle("Team alerts")).not.toBeNull();
  await act(async () => toggle("Daily summary")!.click());
  expect(sent.at(-1)).toMatchObject({
    method: "PUT",
    path: "/v1/lead-desk/owner-alerts",
    body: { summary_days: [0, 1, 2, 3, 4, 5] },
  });
  expect(host.textContent).toContain("7 PM · Mon–Sat");
  const test = [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "Send me a test notification",
  )!;
  await act(async () => test.click());
  expect(sent.at(-1)).toMatchObject({
    method: "POST",
    path: "/v1/lead-desk/notifications/test",
  });
  expect(notify).toHaveBeenCalledWith(
    expect.objectContaining({ tone: "success", title: "Sent to your phone" }),
  );
});

it("sends one test for two quick taps (the robot's 14836c51)", async () => {
  serve(false);
  await act(async () => root.render(<NotificationPrefs />));
  const test = [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "Send me a test notification",
  )!;
  // Both taps land before the button re-renders as "Sending…".
  await act(async () => {
    test.click();
    test.click();
  });
  const tests = sent.filter(
    (call) => call.path === "/v1/lead-desk/notifications/test",
  );
  expect(tests).toHaveLength(1);
  // Once it has answered, another tap sends again.
  const again = [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "Send me a test notification",
  )!;
  await act(async () => again.click());
  expect(
    sent.filter((call) => call.path === "/v1/lead-desk/notifications/test"),
  ).toHaveLength(2);
});

// The test robot (1 Nov 2026, report 853): Phone & alerts drew nothing here
// while this read was out, then the panel pushed the page down 471 px at 1440.
const hold = (path: string) => {
  const served = globalThis.fetch;
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      if (input === path && !init?.method) await held;
      return served(input, init);
    }),
  );
  return async () => {
    await act(async () => release());
    for (let step = 0; step < 4; step += 1)
      await act(async () => Promise.resolve());
  };
};

it("keeps its place while it reads, then shows the switches", async () => {
  serve(false);
  const answer = hold("/v1/lead-desk/notifications");
  await act(async () => root.render(<NotificationPrefs />));
  expect(host.querySelector('[aria-busy="true"]')).not.toBeNull();
  expect(toggle("New enquiry")).toBeNull();
  await answer();
  expect(host.querySelector('[aria-busy="true"]')).toBeNull();
  expect(toggle("New enquiry")).not.toBeNull();
});

it("brings an owner's Daily summary with the rest, never a row later", async () => {
  serve(true);
  const answer = hold("/v1/lead-desk/owner-alerts");
  await act(async () => root.render(<NotificationPrefs />));
  expect(toggle("Team alerts")).toBeNull();
  await answer();
  expect(toggle("Team alerts")).not.toBeNull();
  expect(toggle("Daily summary")).not.toBeNull();
});

it("stays away where there are no Leads", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status: 404 })),
  );
  await act(async () => root.render(<NotificationPrefs />));
  for (let step = 0; step < 4; step += 1)
    await act(async () => Promise.resolve());
  expect(host.innerHTML).toBe("");
});

it("has a switch for chats, and none where the server keeps them with enquiries", async () => {
  serve(false);
  await act(async () => root.render(<NotificationPrefs />));
  await act(async () => toggle("Chats")!.click());
  expect(sent.at(-1)?.body).toMatchObject({ chats: false, new_enquiry: true });
  expect(toggle("Chats")!.checked).toBe(false);
  const older: Partial<ReturnType<typeof prefs>> = prefs(false);
  delete older.chats;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init: RequestInit = {}) => {
      const body = init.body ? JSON.parse(String(init.body)) : null;
      if (body) sent.push({ method: "PUT", path, body });
      return new Response(JSON.stringify({ ...older, ...body }));
    }),
  );
  await act(async () => root.render(<NotificationPrefs key="older" />));
  expect(toggle("Chats")).toBeNull();
  await act(async () => toggle("Missed follow-up")!.click());
  expect(sent.at(-1)?.body).not.toHaveProperty("chats");
});

it("has a switch of its own for what the AI answers, and none on an older server", async () => {
  serve(false);
  await act(async () => root.render(<NotificationPrefs />));
  const mine = "When AI answers someone";
  expect(toggle(mine)!.checked).toBe(true);
  await act(async () => toggle(mine)!.click());
  expect(sent.at(-1)?.body).toMatchObject({ ai_chats: false, chats: true });
  expect(toggle(mine)!.checked).toBe(false);
  expect(toggle("Chats")!.checked).toBe(true);
  // With only this one on, chats are still something they hear about.
  await act(async () => toggle(mine)!.click());
  await act(async () => toggle("Chats")!.click());
  expect(host.querySelector("h2")!.textContent).toContain("chats");
  await act(async () => toggle(mine)!.click());
  expect(host.querySelector("h2")!.textContent).not.toContain("chats");

  const older: Partial<ReturnType<typeof prefs>> = prefs(false);
  delete older.ai_chats;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init: RequestInit = {}) => {
      const body = init.body ? JSON.parse(String(init.body)) : null;
      if (body) sent.push({ method: "PUT", path, body });
      return new Response(JSON.stringify({ ...older, ...body }));
    }),
  );
  await act(async () => root.render(<NotificationPrefs key="older" />));
  expect(toggle(mine)).toBeNull();
  await act(async () => toggle("Chats")!.click());
  expect(sent.at(-1)?.body).not.toHaveProperty("ai_chats");
});

it("says so when nothing is on, and that a computer alone hears nothing", async () => {
  const silent = {
    ...prefs(false),
    new_enquiry: false,
    chats: false,
    ai_chats: false,
    follow_up_due: false,
    missed_follow_up: false,
  };
  const answer = (value: object) =>
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(value))),
    );
  answer(silent);
  await act(async () => root.render(<NotificationPrefs />));
  expect(host.querySelector("h2")!.textContent).toBe("Your phone stays silent");
  expect(host.textContent).toContain("Turn on what you want to hear");
  answer({ ...prefs(false), phones: 0 });
  await act(async () => root.render(<NotificationPrefs key="no-phone" />));
  expect(host.textContent).toContain(noPhoneWords(false));
});

it("says so and offers to try again when there is no connection", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }),
  );
  await act(async () => root.render(<NotificationPrefs />));
  for (let step = 0; step < 4; step += 1)
    await act(async () => Promise.resolve());
  expect(host.textContent).toContain("Your notifications didn't load.");
  serve(false);
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>(
        '[data-sx-feature="settings_notice_again"]',
      )!
      .click(),
  );
  for (let step = 0; step < 4; step += 1)
    await act(async () => Promise.resolve());
  expect(toggle("New enquiry")).not.toBeNull();
});

it("has a switch for payments, and hides their amounts and holds them in quiet time", async () => {
  // An older server knows none of it: nothing shows and nothing is sent.
  serve(true);
  await act(async () => root.render(<NotificationPrefs key="older" />));
  expect(toggle("Payments")).toBeNull();
  await act(async () => toggle("Missed follow-up")!.click());
  expect(sent.at(-1)?.body).not.toHaveProperty("payments");

  const now = {
    ...prefs(true),
    payments: true,
    hold_payments: false,
    hide_amounts: false,
  };
  let mine: Record<string, unknown> = now;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init: RequestInit = {}) => {
      const body = init.body ? JSON.parse(String(init.body)) : null;
      if (body) sent.push({ method: "PUT", path, body });
      return new Response(
        JSON.stringify(
          path.endsWith("/notifications")
            ? (mine = { ...mine, ...body })
            : owner,
        ),
      );
    }),
  );
  await act(async () => root.render(<NotificationPrefs />));
  expect(toggle("Payments")!.checked).toBe(true);
  expect(host.querySelector("h2")!.textContent).toContain("payments");
  // Only the amount goes: the lock screen says who paid (paid_push.py).
  expect(document.body.textContent).toContain(
    "Your lock screen still shows the name",
  );
  await act(async () => toggle("Hide amounts")!.click());
  expect(sent.at(-1)?.body).toMatchObject({
    payments: true,
    hold_payments: false,
    hide_amounts: true,
  });
  // Payments ring after work too, until the person holds them.
  const hold = "Hold payments too";
  expect(toggle(hold)!.checked).toBe(false);
  expect(host.textContent).toContain(". Payments at any hour");
  await act(async () => toggle(hold)!.click());
  expect(sent.at(-1)?.body).toMatchObject({ hold_payments: true });
  expect(host.textContent).not.toContain("Payments at any hour");
  // Without quiet time there is nothing to hold.
  await act(async () => toggle("Quiet after work")!.click());
  expect(toggle(hold)).toBeNull();
  await act(async () => toggle("Payments")!.click());
  expect(toggle("Hide amounts")).toBeNull();
  expect(host.querySelector("h2")!.textContent).not.toContain("payments");
});
