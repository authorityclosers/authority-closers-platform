import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { eventText } from "./event-text";
import type { LeadDetail, LeadEvent, LeadWorth } from "./leads-client";
import { RefundSheet, saysWorth, WorthLine, WorthSheet } from "./worth-line";

const phone = vi.hoisted(() => ({ iPhone: false }));
vi.mock("../in-app-client", async (original) => ({
  ...(await original<typeof import("../in-app-client")>()),
  useIPhoneApp: () => phone.iPhone,
}));

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const LEAD = "11111111-1111-4111-8111-111111111111";
const detail = (more: Partial<LeadDetail> = {}, stage = "interested") =>
  ({
    lead: { lead_id: LEAD, stage },
    can_edit: true,
    takes_worth: true,
    ...more,
  }) as unknown as LeadDetail;
const worth = (more: Partial<LeadWorth>): LeadWorth => ({
  amount: 7_200,
  by: "usual",
  ...more,
});

let host: HTMLElement;
let root: Root;
let sent: { path: string; body: Record<string, unknown> }[];
const closed = vi.fn();
const saved = vi.fn();
let status = 200;
let refusal: Record<string, unknown> = {};
let answer: Record<string, unknown> = {};

beforeEach(() => {
  sent = [];
  status = 200;
  refusal = {};
  answer = {};
  phone.iPhone = false;
  closed.mockClear();
  saved.mockClear();
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      sent.push({
        path: String(input),
        body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
      });
      return new Response(
        status === 200
          ? JSON.stringify(answer)
          : JSON.stringify({ detail: "Not now", ...refusal }),
        { status },
      );
    }),
  );
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const settle = () =>
  act(async () => new Promise((done) => setTimeout(done, 5)));
const at = <T extends HTMLElement>(feature: string) =>
  document.querySelector<T>(`[data-sx-feature="${feature}"]`)!;
const write = (feature: string, words: string) =>
  act(async () => {
    const box = at<HTMLInputElement>(feature);
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(box, words);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
const tap = async (feature: string) => {
  await act(async () => at(feature).click());
  await settle();
};
const line = async (
  value: LeadWorth | null,
  more: Partial<LeadDetail> = {},
) => {
  await act(async () =>
    root.render(
      <WorthLine detail={detail({ worth: value, ...more })} onOpen={closed} />,
    ),
  );
  return host.textContent;
};

it("says what a lead may bring and where that comes from", async () => {
  expect(
    await line(
      worth({ by: "pieces", pieces: 30, pieces_from: "form", each: 240 }),
    ),
  ).toBe("May bring ₹7,20030 × ₹240Change it");
  expect(await line(worth({ by: "set" }))).toBe("May bring ₹7,200Change it");
  expect(
    await line(worth({ amount: 2_000, low: 300, high: 20_000 })),
  ).toContain("Your sales: ₹300 to ₹20,000");
  // One tap opens it; without the right to change the lead it is only said.
  await tap("lead_worth");
  expect(closed).toHaveBeenCalledOnce();
  await line(worth({ by: "set" }), { can_edit: false });
  expect(host.querySelector("button")).toBeNull();
});

it("says nothing where one usual price does, a quoted price stands there or nobody knows", async () => {
  expect(await line(null)).toBe("");
  const price = { said: "quoted", amount: 7_200 } as LeadDetail["price"];
  expect(await line(worth({ by: "quoted" }), { price })).toBe("");
  // A budget came up since: their quote still counts, so it is said.
  const budget = { said: "budget", amount: 5_000 } as LeadDetail["price"];
  expect(await line(worth({ by: "quoted" }), { price: budget })).toContain(
    "May bring ₹7,200Quoted to them",
  );
  expect(await line(worth({ amount: null, by: null }))).toBe("");
  expect(saysWorth(detail())).toBe(false);
});

const sheet = (value: LeadWorth | null) =>
  act(async () =>
    root.render(
      <WorthSheet
        detail={detail({ worth: value })}
        onClose={closed}
        onSaved={saved}
      />,
    ),
  );

it("takes how many they want, or an amount, never both", async () => {
  await sheet(worth({ by_pieces: true }));
  await write("lead_worth_amount", "12k");
  await write("lead_worth_pieces", "30");
  expect(at<HTMLInputElement>("lead_worth_amount").value).toBe("");
  await tap("lead_worth_save");
  expect(sent).toHaveLength(1);
  expect(sent[0]!.path).toBe(`/v1/lead-desk/leads/${LEAD}/worth`);
  expect(sent[0]!.body).toEqual({
    command_id: expect.any(String),
    pieces: 30,
  });
  expect(saved).toHaveBeenCalledOnce();
  expect(closed).toHaveBeenCalledOnce();
});

it("asks only an amount where there is no price list, and takes it off again", async () => {
  await sheet(worth({ by: "set", amount: 12_000 }));
  expect(at("lead_worth_pieces")).toBeNull();
  // Nothing changed is nothing sent.
  await tap("lead_worth_save");
  expect(sent).toHaveLength(0);
  await tap("lead_worth_remove");
  expect(sent[0]!.body).toEqual({ command_id: expect.any(String) });
});

it("sends the same change again as the same one", async () => {
  await sheet(null);
  await write("lead_worth_amount", "9,000");
  status = 500;
  await tap("lead_worth_save");
  expect(document.querySelector('[role="alert"]')).not.toBeNull();
  status = 200;
  await tap("lead_worth_save");
  expect(sent[1]!.body).toEqual(sent[0]!.body);
  expect(saved).toHaveBeenCalledOnce();
});

const refund = (won: number | null, canUndo: boolean) =>
  act(async () =>
    root.render(
      <RefundSheet
        detail={detail({ won_amount: won }, "won")}
        canUndo={canUndo}
        onClose={closed}
        onSaved={saved}
      />,
    ),
  );

it("writes down a part that was given back, and what stays", async () => {
  await refund(20_000, false);
  expect(at("lead_refund_all")).toBeNull();
  await write("lead_refund_amount", "25,000");
  expect(at<HTMLButtonElement>("lead_refund_save").disabled).toBe(true);
  // All of it is a manager's to take back.
  await write("lead_refund_amount", "20,000");
  expect(at<HTMLButtonElement>("lead_refund_save").disabled).toBe(true);
  await write("lead_refund_amount", "5,000");
  expect(document.querySelector("dialog")!.textContent).toContain(
    "₹15,000 stays",
  );
  await tap("lead_refund_save");
  expect(sent[0]!.path).toBe(`/v1/lead-desk/leads/${LEAD}/refund`);
  expect(sent[0]!.body).toMatchObject({ amount: 5_000 });
});

it("asks when Razorpay told of that amount already", async () => {
  const dialog = () => document.querySelector("dialog")!.textContent;
  const told = (refund_id: string, day: string) => ({
    refund_id,
    amount: 1_000,
    at: `${day}T06:30:00Z`,
  });
  status = 409;
  refusal = {
    detail: "In the server's words",
    came_back: [told("rfnd_1", "2020-01-03")],
  };
  await refund(20_000, true);
  await write("lead_refund_amount", "1,000");
  await tap("lead_refund_save");
  expect(dialog()).toContain(
    "₹1,000 already came back through Razorpay on 3 Jan 2020.",
  );
  expect(dialog()).toContain("Is this another one?");
  expect(dialog()).not.toContain("In the server's words");
  expect(at("lead_refund_save")).toBeNull();
  expect(saved).not.toHaveBeenCalled();
  // A second one was told meanwhile: asked anew, about both.
  refusal.came_back = [
    told("rfnd_1", "2020-01-03"),
    told("rfnd_2", "2020-01-05"),
  ];
  await tap("lead_refund_another");
  expect(sent[1]!.body).toMatchObject({
    amount: 1_000,
    another_than: ["rfnd_1"],
  });
  expect(dialog()).toContain("2 times, last on 5 Jan 2020.");
  status = 200;
  await tap("lead_refund_another");
  expect(sent[2]!.body).toMatchObject({ another_than: ["rfnd_1", "rfnd_2"] });
  expect(saved).toHaveBeenCalledTimes(1);
  expect(closed).toHaveBeenCalledTimes(1);
});

it("writes nothing down when it is the same refund, and asks anew for another amount", async () => {
  status = 409;
  refusal = {
    came_back: [{ refund_id: "rfnd_1", amount: 1_000, at: null }],
  };
  await refund(20_000, true);
  await write("lead_refund_amount", "1,000");
  await tap("lead_refund_save");
  expect(document.querySelector("dialog")!.textContent).toContain(
    "₹1,000 already came back through Razorpay.",
  );
  // The iPhone app speaks of no payment links.
  phone.iPhone = true;
  await refund(20_000, true);
  expect(document.querySelector("dialog")!.textContent).toContain(
    "₹1,000 was already given back.",
  );
  await write("lead_refund_amount", "2,000");
  expect(at("lead_refund_another")).toBeNull();
  refusal.came_back = [{ refund_id: "rfnd_2", amount: 2_000, at: null }];
  await tap("lead_refund_save");
  expect(sent[1]!.body).not.toHaveProperty("another_than");
  await tap("lead_refund_same");
  expect(sent).toHaveLength(2);
  expect(saved).not.toHaveBeenCalled();
  expect(closed).toHaveBeenCalledTimes(1);
});

it("writes down only what is beyond those Razorpay told of", async () => {
  const dialog = () => document.querySelector("dialog")!.textContent;
  const told = [
    { refund_id: "rfnd_1", amount: 1_000, at: null },
    { refund_id: "rfnd_2", amount: 742, at: null },
  ];
  status = 409;
  refusal = { came_back: told };
  await refund(20_000, true);
  await write("lead_refund_amount", "1,500");
  await tap("lead_refund_save");
  expect(dialog()).toContain("Is one of these in the ₹1,500?");
  expect(at("lead_refund_another")).toBeNull();
  expect(at("lead_refund_beyond").textContent).toBe("Write down ₹1,500");
  status = 200;
  await tap("lead_refund_included"); // the first, ₹1,000
  expect(at("lead_refund_beyond").textContent).toBe("Write down ₹500");
  await tap("lead_refund_beyond");
  expect(sent[1]!.body).toMatchObject({
    amount: 500,
    another_than: ["rfnd_1", "rfnd_2"],
  });
  expect(saved).toHaveBeenCalledOnce();
});

it("writes nothing when the two that came make up the amount", async () => {
  status = 409;
  refusal = {
    came_back: [
      { refund_id: "rfnd_1", amount: 1_000, at: null },
      { refund_id: "rfnd_2", amount: 500, at: null },
    ],
  };
  await refund(20_000, true);
  await write("lead_refund_amount", "1,500");
  await tap("lead_refund_save");
  expect(at("lead_refund_beyond").textContent).toBe("It is all counted");
  await tap("lead_refund_beyond");
  expect(sent).toHaveLength(1);
  expect(saved).not.toHaveBeenCalled();
  expect(closed).toHaveBeenCalledOnce();
});

it("says that a payment link still works after the sale is off, and ends it", async () => {
  const off = {
    lead: { lead_id: LEAD, stage: "new" },
    can_edit: true,
    sales: {
      links: [
        { link_id: "plink_paid", amount: 4_975, state: "back" },
        { link_id: "plink_rest", amount: 4_975, state: "open" },
      ],
    },
  };
  answer = off;
  await refund(9_950, true);
  await tap("lead_refund_all");
  await tap("lead_refund_save");
  const dialog = document.querySelector("dialog")!;
  expect(dialog.textContent).toContain("The payment link still works");
  expect(dialog.textContent).toContain("₹4,975");
  expect(saved).toHaveBeenCalledOnce();
  expect(closed).not.toHaveBeenCalled();
  await tap("lead_refund_end_link");
  expect(sent[1]!.path).toBe(
    `/v1/lead-desk/razorpay/leads/${LEAD}/links/plink_rest/end`,
  );
  expect(closed).toHaveBeenCalledOnce();
  // The iPhone app speaks of no payment links.
  phone.iPhone = true;
  act(() => root.unmount());
  root = createRoot(host);
  await refund(9_950, true);
  await tap("lead_refund_all");
  await tap("lead_refund_save");
  expect(closed).toHaveBeenCalledTimes(2);
});

it("asks what about the rest when all that came in went back", async () => {
  const dialog = () => document.querySelector("dialog")!.textContent;
  const open = { rest_open: { came_in: 4_975, still_to_pay: 4_975 } };
  status = 409;
  // Razorpay's question comes first, and its answer stays said.
  refusal = {
    came_back: [{ refund_id: "rfnd_1", amount: 4_975, at: null }],
  };
  await refund(9_950, true);
  await write("lead_refund_amount", "4,975");
  await tap("lead_refund_save");
  refusal = open;
  await tap("lead_refund_another");
  expect(dialog()).toContain("What about the other ₹4,975?");
  expect(dialog()).not.toContain("stays");
  // Nothing is chosen for them, and nothing saved until they do.
  expect(at("lead_refund_save")).toBeNull();
  expect(saved).not.toHaveBeenCalled();
  status = 200;
  await tap("lead_refund_sale_off");
  expect(sent[2]!.body).toMatchObject({
    amount: 4_975,
    another_than: ["rfnd_1"],
    rest: "off",
  });
  expect(saved).toHaveBeenCalledOnce();
});

it("lets a seller say they still pay the rest, and a manager take it off", async () => {
  status = 409;
  refusal = { rest_open: { came_in: 4_975, still_to_pay: 4_975 } };
  await refund(9_950, false);
  await write("lead_refund_amount", "4,975");
  await tap("lead_refund_save");
  expect(sent[0]!.body).not.toHaveProperty("rest");
  expect(at("lead_refund_sale_off")).toBeNull();
  // Another amount is another question.
  await write("lead_refund_amount", "1,000");
  expect(at("lead_refund_still_due")).toBeNull();
  await write("lead_refund_amount", "4,975");
  await tap("lead_refund_save");
  status = 200;
  await tap("lead_refund_still_due");
  expect(sent[2]!.body).toMatchObject({ amount: 4_975, rest: "still_due" });
  expect(saved).toHaveBeenCalledOnce();
});

it("takes the whole sale back for a manager", async () => {
  await refund(20_000, true);
  await tap("lead_refund_all");
  expect(document.querySelector("dialog")!.textContent).toContain(
    "the lead opens again",
  );
  await tap("lead_refund_save");
  expect(sent[0]!.body).not.toHaveProperty("amount");
});

it("keeps both in the lead's history, in plain words", () => {
  const event = (more: Partial<LeadEvent>) =>
    eventText({
      kind: "edited",
      actor_name: "Asha",
      ...more,
    } as unknown as LeadEvent);
  expect(event({ worth: { amount: 12_000 }, changed: ["worth"] })).toEqual({
    title: "Asha said what it may bring",
    detail: "₹12,000",
  });
  expect(event({ worth: { pieces: 30 } }).detail).toBe("30 pieces");
  expect(event({ worth: {} }).title).toBe("Asha took off what it may bring");
  expect(event({ refund: { amount: 5_000, left: 15_000 } })).toEqual({
    title: "Asha gave ₹5,000 back",
    detail: "₹15,000 stays",
  });
});
