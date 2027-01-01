import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { followUpPassed } from "./leads-client";
import { MessageSheet } from "./message-sheet";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const target = {
  leadId: "lead-1",
  phone: "+919999900001",
  name: "Asha Example",
  interest: null,
};
const templates = [
  { key: "intro", label: "Intro", text: "Hi {leadName}, this is {myName}." },
];

// Owner, 19 Oct: the WhatsApp and SMS buttons beside Call open the sheet on
// the channel tapped.
it.each([
  ["whatsapp", /^https:\/\/wa\.me\//],
  ["sms", /^sms:/],
] as const)(
  "opens on %s when that button was tapped",
  async (channel, href) => {
    await act(async () =>
      root.render(
        <MessageSheet
          open
          target={target}
          templates={templates}
          myName="Ravi"
          org="Example Co"
          channel={channel}
          onClose={() => {}}
        />,
      ),
    );
    const send = [
      ...document.querySelectorAll<HTMLAnchorElement>("a[href]"),
    ].find((link) => /wa\.me|^sms:/.test(link.getAttribute("href") ?? ""));
    expect(send?.getAttribute("href")).toMatch(href);
  },
);

// PR #663 review (P1): a held send must not open WhatsApp while this channel's
// limits are still being read; a failed read does not hold it for ever.
it("holds the send until the channel's limits are read", async () => {
  let answer: (response: Response) => void = () => {};
  vi.stubGlobal(
    "fetch",
    vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    ),
  );
  await act(async () =>
    root.render(
      <MessageSheet
        open
        target={target}
        templates={templates}
        myName="Ravi"
        org="Example Co"
        channel="whatsapp"
        onClose={() => {}}
      />,
    ),
  );
  const send = () =>
    [...document.querySelectorAll<HTMLAnchorElement>("a[href]")].find((link) =>
      /wa\.me/.test(link.getAttribute("href") ?? ""),
    );
  expect(send()?.getAttribute("aria-disabled")).toBe("true");
  expect(send()?.textContent).toContain("Checking");
  const click = new MouseEvent("click", { bubbles: true, cancelable: true });
  send()?.dispatchEvent(click);
  expect(click.defaultPrevented).toBe(true);

  await act(async () => {
    answer(new Response("{}", { status: 500 }));
  });
  expect(send()?.getAttribute("aria-disabled")).toBeNull();
  expect(send()?.textContent).toContain("Open WhatsApp");
});

const ready = [
  { key: "intro", label: "Introduction", text: "Hi {first_name}, hello." },
  {
    key: "missed_follow_up",
    label: "Sorry I'm late",
    text: "Hi {first_name}, sorry I missed our time.",
  },
];
const chips = () =>
  [
    ...document.querySelectorAll<HTMLButtonElement>(
      '[aria-label="Ready messages"] button',
    ),
  ].map((chip) => [chip.textContent, chip.getAttribute("aria-pressed")]);

// The time set with the lead has passed: the message that says sorry is first
// and ready to send; on time, the sheet opens as before.
it("puts the message for a missed follow-up first when the time has passed", async () => {
  const draw = (late: boolean) =>
    act(async () =>
      root.render(
        <MessageSheet
          key={String(late)}
          open
          target={target}
          templates={ready}
          myName="Ravi"
          org="Example Co"
          late={late}
          onClose={() => {}}
        />,
      ),
    );
  await draw(true);
  expect(chips()).toEqual([
    ["Sorry I'm late", "true"],
    ["Introduction", "false"],
  ]);
  expect(document.querySelector("textarea")?.value).toBe(
    "Hi Asha, sorry I missed our time.",
  );
  await draw(false);
  expect(chips()[0]).toEqual(["Introduction", "true"]);
});

const came = { kind: "captured", at: "2026-11-20T08:00:00Z" } as const;

it("calls a follow-up passed only when a set time has gone by", () => {
  const now = Date.parse("2026-12-01T10:00:00Z");
  const lead = {
    why_kind: "due",
    stage: "interested",
    next_action_at: "2026-12-01T08:00:00Z",
  } as const;
  const passed = (change: object = {}) =>
    followUpPassed({ ...lead, ...change }, [came], now);
  expect(passed()).toBe(true);
  // A few minutes late is still on time; a first call or a retry is no promise.
  expect(passed({ next_action_at: "2026-12-01T09:55:00Z" })).toBe(false);
  expect(passed({ stage: "new" })).toBe(false);
  expect(passed({ why_kind: "retry" })).toBe(false);
  expect(passed({ next_action_at: null })).toBe(false);
});

// An enquiry sent again makes the lead due at that moment, with no time set
// with the person: nothing to be sorry for.
it("does not call it passed when they only asked again", () => {
  const now = Date.parse("2026-12-01T10:00:00Z");
  const lead = {
    why_kind: "due",
    stage: "interested",
    next_action_at: "2026-12-01T08:00:00Z",
  } as const;
  const again = (at: string) => [{ kind: "repeat", at } as const, came];
  expect(followUpPassed(lead, again("2026-12-01T08:00:00Z"), now)).toBe(false);
  expect(followUpPassed(lead, again("2026-12-01T07:59:58Z"), now)).toBe(false);
  // They asked again on another day: the time set with them did pass.
  expect(followUpPassed(lead, again("2026-11-28T08:00:00Z"), now)).toBe(true);
  // The lead's own last enquiry says the same; with no history, never sorry.
  expect(
    followUpPassed(
      { ...lead, last_enquiry_at: "2026-12-01T08:00:00Z" },
      [came],
      now,
    ),
  ).toBe(false);
  expect(followUpPassed(lead, [], now)).toBe(false);
});

it("keeps a changed message while another ready one is looked at", async () => {
  await act(async () =>
    root.render(
      <MessageSheet
        open
        target={target}
        templates={[
          ...templates,
          { key: "late", label: "Sorry", text: "Sorry {first_name}." },
        ]}
        myName="Ravi"
        org="Example Co"
        onClose={() => {}}
      />,
    ),
  );
  const box = () => document.querySelector("textarea")!;
  const pick = (label: string) =>
    act(async () =>
      [...document.querySelectorAll("button")]
        .find((button) => button.textContent === label)!
        .click(),
    );
  const ready = box().value;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )?.set?.call(box(), "Call me at five");
    box().dispatchEvent(new Event("input", { bubbles: true }));
  });
  await pick("Sorry");
  expect(box().value).toBe("Sorry Asha.");
  await pick("Intro");
  expect(box().value).toBe("Call me at five");
  // A tap on the picked one gives its own words back.
  await pick("Intro");
  expect(box().value).toBe(ready);
});

// leads/say/: words that leave from the seller's own phone are held against
// the founder's approved prices before WhatsApp opens.
it("holds a wrong price before the own WhatsApp opens", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const held = "You wrote “₹175”. Approved: ₹199 each.";
  let owner = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init: RequestInit = {}) =>
      path.endsWith("/say/check")
        ? new Response(
            JSON.stringify(
              String(init.body).includes("175")
                ? { held, can_go: owner }
                : { held: null, can_go: false },
            ),
          )
        : new Response("{}", { status: 500 }),
    ),
  );
  const draw = (key: string, text: string) =>
    act(async () =>
      root.render(
        <MessageSheet
          key={key}
          open
          holds
          target={target}
          templates={[{ key: "price", label: "Price", text }]}
          myName="Ravi"
          org="Example Co"
          onClose={() => {}}
        />,
      ),
    );
  const pause = () =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
  const send = () =>
    document.querySelector<HTMLAnchorElement>("a[href*='wa.me']")!;
  const button = () =>
    [...document.querySelectorAll("button")].find(
      (one) => one.textContent === "Send as it is",
    );
  await draw("seller", "One lamp is ₹175");
  expect(send().getAttribute("aria-disabled")).toBe("true");
  await pause();
  expect(document.body.textContent).toContain(held);
  expect(send().getAttribute("aria-disabled")).toBe("true");
  expect(button()).toBeUndefined();

  await draw("right", "One lamp is ₹199");
  await pause();
  expect(document.body.textContent).not.toContain("Approved");
  expect(send().getAttribute("aria-disabled")).toBeNull();

  owner = true;
  await draw("owner", "One lamp is ₹175");
  await pause();
  expect(send().getAttribute("aria-disabled")).toBe("true");
  await act(async () => button()!.click());
  expect(send().getAttribute("aria-disabled")).toBeNull();
  vi.useRealTimers();
});
