// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const push = vi.hoisted(() => vi.fn());
const phone = vi.hoisted(() => ({ iPhone: false }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
  usePathname: () => "/leads/money",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next/link", () => ({
  default: ({ children, ...props }: React.ComponentProps<"a">) => (
    <a {...props}>{children}</a>
  ),
}));
vi.mock("../../in-app-client", async (original) => ({
  ...(await original<typeof import("../../in-app-client")>()),
  useIPhoneApp: () => phone.iPhone,
}));
vi.mock("qrcode.react", () => ({
  QRCodeCanvas: ({ value }: { value: string }) => <i data-qr={value} />,
}));

const notify = vi.hoisted(() => vi.fn());
vi.mock("../../notice-center", async (original) => ({
  ...(await original<typeof import("../../notice-center")>()),
  notify,
}));

import { takeHandedLead } from "../lead-handoff";
import type { MoneyPageData, PersonRow } from "./money-client";
import { resetBackCloseForTests } from "../../ui/back-close";
import { firstToRemind, MoneyView } from "./money-page";
import { dayAfter } from "./money-words";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  resetBackCloseForTests();
  window.history.replaceState(null, "");
  // Steps in the history as a browser takes them, without loading a page.
  vi.spyOn(window.history, "go").mockImplementation(() => {
    window.history.replaceState(null, "");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  phone.iPhone = false;
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  push.mockClear();
});

const row = (n: number, more: Partial<PersonRow> = {}): PersonRow => ({
  lead_id: `00000000-0000-4000-8000-00000000000${n}`,
  name: `Fictional ${n}`,
  phone_last4: "0110",
  phone: "+919811100110",
  owner_person_id: null,
  owner_name: null,
  left: 5000,
  due: dayAfter(-3),
  days_late: 3,
  promised: null,
  reminded_at: null,
  can_change: true,
  ...more,
});
const page = (rows: PersonRow[], more: Partial<MoneyPageData> = {}) => ({
  total: rows.reduce((sum, one) => sum + one.left, 0),
  people: rows.length,
  late: rows.length,
  late_left: 0,
  most_days: 3,
  promised: 0,
  came_in: 0,
  rows,
  more: 0,
  came: [],
  sold: 0,
  last_list: null,
  can_add: true,
  can_manage: true,
  ...more,
});
const SETUP = {
  revision: 1,
  upi: "fictional@okbank",
  payee: "Fictional Homes",
  suggested_upi: null,
  company: "Fictional Homes",
  ladder: false,
  steps: ["before", "day", "after3", "after7"],
  whatsapp: "ready",
  template: "payment_reminder",
  sample: "Hi Asha, ₹5,000 is due",
  can_set_upi: true,
  can_manage: true,
};
const ASK = {
  can_send: true,
  how: "words",
  text: "Hi Fictional 1, a small reminder",
  language: "en",
  languages: ["en", "hi", "mr"],
  amount: 5000,
  day: null,
  with_qr: false,
  upi: null,
  payee: null,
  mark: "as-read",
  needs_yes: false,
  why: null,
  words: null,
};

/** The server: its pages by method and path, and what was sent to it. */
function server(answers: Record<string, unknown>) {
  const sent: { at: string; body: Record<string, unknown> }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const at = `${init.method ?? "GET"} ${String(url).replace("/v1/lead-desk/money", "").split("?")[0]}`;
      if (typeof init.body === "string")
        sent.push({ at, body: JSON.parse(init.body) });
      const found = answers[at];
      return found === undefined
        ? new Response("{}", { status: 404 })
        : new Response(JSON.stringify(found), { status: 200 });
    }),
  );
  return sent;
}
const person = (one: PersonRow) => ({
  person: one,
  dues: [
    {
      due_id: "due-1",
      amount: one.left,
      left: one.left,
      due: one.due,
      days_late: one.days_late,
      what: "Second part",
      ref: null,
      source: "hand",
      file: null,
      by: null,
      at: null,
    },
  ],
  pays: [],
});
const show = () =>
  act(async () => root.render(<MoneyView initialLead={null} me={null} />));
const press = (name: string) =>
  act(async () => {
    const found = document.querySelector<HTMLElement>(
      `[data-sx-feature="${name}"]`,
    );
    expect(found, name).not.toBeNull();
    found!.click();
  });

it("picks who to remind: late, not promised, not reminded today", () => {
  const today = new Date().toISOString();
  expect(
    firstToRemind([
      row(1, { promised: dayAfter(2) }),
      row(2, { reminded_at: today }),
      row(3, { can_change: false }),
      row(4),
    ])?.lead_id,
  ).toBe(row(4).lead_id);
  expect(
    firstToRemind([row(1, { days_late: 0, due: dayAfter(4) })]),
  ).toBeNull();
});

it("shows the sum, the first to remind and everyone else once", async () => {
  server({
    "GET ": page([row(1, { left: 480_000 }), row(2)], { came_in: 160_000 }),
    "GET /settings": SETUP,
  });
  await show();
  expect(host.textContent).toContain("to collect");
  expect(host.textContent).toContain("₹1.6L came in");
  const first = host.querySelector('[aria-label="Remind first"]')!;
  expect(first.textContent).toContain("Fictional 1");
  const list = host.querySelector('[aria-label="Who still has to pay"]')!;
  expect(list.textContent).toContain("Fictional 2");
  expect(list.textContent).not.toContain("Fictional 1");
  // A call goes through the lead, and its Back comes back here.
  await press("money_first_call");
  expect(push).toHaveBeenCalledWith("/leads");
  expect(takeHandedLead()).toMatchObject({
    leadId: row(1).lead_id,
    call: true,
    back: true,
  });
});

it("keeps the amounts when a later read fails, and says from when they are", async () => {
  const answers: Record<string, unknown> = {
    "GET ": page([row(1, { left: 480_000 })]),
    "GET /settings": SETUP,
  };
  server(answers);
  await show();
  expect(host.querySelector("[data-from-before]")).toBeNull();
  const back = async () => {
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await act(async () => {
      await new Promise((done) => setTimeout(done, 0));
    });
  };
  const good = answers["GET "];
  delete answers["GET "];
  await back();
  const line = host.querySelector("[data-from-before]")!;
  expect(line.textContent).toContain("Not updated since today");
  expect(host.textContent).toContain("Fictional 1");
  answers["GET "] = good;
  await press("ui_from_before_try_again");
  expect(host.querySelector("[data-from-before]")).toBeNull();
});

it("says that there are more sold leads than its list shows", async () => {
  server({
    "GET ": page([row(1)], { sold: 201 }),
    "GET /settings": SETUP,
  });
  await show();
  await press("money_page_add");
  expect(document.body.textContent).toContain("200+ without an amount to pay");
});

it("reminds with the words that were shown", async () => {
  const one = row(1);
  const sent = server({
    "GET ": page([one]),
    "GET /settings": SETUP,
    [`GET /${one.lead_id}`]: person(one),
    [`GET /${one.lead_id}/remind`]: ASK,
    [`POST /${one.lead_id}/remind`]: {
      sent: true,
      problem: null,
      money: person(one),
    },
  });
  await show();
  await press("money_first_remind");
  expect(document.body.textContent).toContain("a small reminder");
  await press("money_remind_send");
  expect(sent).toHaveLength(1);
  expect(sent[0].body).toMatchObject({
    language: "en",
    agreed: false,
    qr: null,
    mark: "as-read",
  });
});

it("asks for their yes first, and opens the person's own WhatsApp where the company's can't send", async () => {
  const one = row(1);
  const answers: Record<string, unknown> = {
    "GET ": page([one]),
    "GET /settings": SETUP,
    [`GET /${one.lead_id}`]: person(one),
    [`GET /${one.lead_id}/remind`]: { ...ASK, needs_yes: true },
  };
  server(answers);
  await show();
  await press("money_first_remind");
  const send = () =>
    document.querySelector<HTMLButtonElement>(
      '[data-sx-feature="money_remind_send"]',
    );
  expect(send()!.disabled).toBe(true);
  await press("money_remind_agreed");
  expect(send()!.disabled).toBe(false);
  act(() => root.unmount());
  root = createRoot(host);
  answers[`GET /${one.lead_id}/remind`] = {
    ...ASK,
    can_send: false,
    how: null,
    why: "number",
    words: "Your company’s WhatsApp isn’t connected yet.",
  };
  await show();
  await press("money_first_remind");
  expect(send()).toBeNull();
  expect(
    document.querySelector<HTMLAnchorElement>(
      '[data-sx-feature="money_remind_own"]',
    )!.href,
  ).toMatch(/^https:\/\/wa\.me\/919811100110\?text=Hi%20Fictional/);
  // Whether it went only they know: they say so, and it counts as today's.
  answers[`POST /${one.lead_id}/reminded`] = person(one);
  const sent = server(answers);
  await press("money_remind_own");
  expect(sent).toHaveLength(0);
  await press("money_remind_own_sent");
  expect(sent.map(({ at }) => at)).toEqual([`POST /${one.lead_id}/reminded`]);
});

it("offers nothing at night, not even a call", async () => {
  const one = row(1);
  server({
    "GET ": page([one]),
    "GET /settings": SETUP,
    [`GET /${one.lead_id}`]: person(one),
    [`GET /${one.lead_id}/remind`]: {
      ...ASK,
      can_send: false,
      why: "night",
      words: "Reminders go between 8 in the morning and 8 in the evening.",
    },
  });
  await show();
  await press("money_first_remind");
  expect(document.body.textContent).toContain("8 in the morning");
  for (const way of ["send", "own", "call"])
    expect(
      document.querySelector(`[data-sx-feature="money_remind_${way}"]`),
      way,
    ).toBeNull();
});

it("saves another promised day by its button, not while it is picked", async () => {
  const one = row(1);
  const sent = server({
    "GET ": page([one]),
    "GET /settings": SETUP,
    [`GET /${one.lead_id}`]: person(one),
    [`POST /${one.lead_id}/promise`]: person({ ...one, promised: dayAfter(9) }),
  });
  await show();
  await press("money_first_open");
  await press("money_person_promise");
  const input = document.querySelector<HTMLInputElement>('input[type="date"]')!;
  const pick = (day: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(input, day);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const save = () =>
    document.querySelector<HTMLButtonElement>(
      '[data-sx-feature="money_promise_other"]',
    )!;
  await pick(dayAfter(200));
  expect(save().disabled).toBe(true);
  await pick(dayAfter(9));
  expect(sent).toHaveLength(0);
  await press("money_promise_other");
  expect(sent[0].body).toMatchObject({ day: dayAfter(9) });
});

it("shows a QR for the amount and who gets it; the iPhone app has none", async () => {
  const one = row(1);
  server({
    "GET ": page([one]),
    "GET /settings": SETUP,
    [`GET /${one.lead_id}`]: person(one),
  });
  await show();
  await press("money_first_open");
  await press("money_person_qr");
  expect(
    document.querySelector("[data-qr]")!.getAttribute("data-qr"),
  ).toContain("pa=fictional@okbank&pn=Fictional%20Homes&am=5000.00");
  expect(document.body.textContent).toContain(
    "Goes straight to Fictional Homes, fictional@okbank",
  );
  // A smaller amount on the QR is the amount that came in.
  const input = document.querySelector<HTMLInputElement>(
    '[data-sx-feature="money_qr"] input',
  )!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, "1200");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(
    document.querySelector("[data-qr]")!.getAttribute("data-qr"),
  ).toContain("am=1200.00");
  await press("money_qr_paid");
  expect(
    document.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!
      .value,
  ).toBe("1,200");
  act(() => root.unmount());
  root = createRoot(host);
  phone.iPhone = true;
  await show();
  await press("money_first_open");
  expect(
    document.querySelector('[data-sx-feature="money_person_qr"]'),
  ).toBeNull();
  await act(async () => root.render(null));
});

it("sends a payment link for what is left, and lists the links; the iPhone app has none", async () => {
  const one = row(1, { left: 1180.5 });
  const link = {
    link_id: "plink_1",
    url: "https://pay.example/one",
    amount: 700,
    words: "Two lamps",
    state: "open",
    paid: 0,
    back: 0,
    made_at: null,
    paid_at: null,
    ends_at: null,
    test: false,
    by_name: null,
  };
  const sales = { products: false, pay: true, wants: [], total: null };
  const answers = {
    "GET ": page([one]),
    "GET /settings": { ...SETUP, pay_link: true },
    [`GET /${one.lead_id}`]: person(one),
    "GET /v1/lead-desk/razorpay": {
      account: {},
      links: [{ lead_id: row(2).lead_id, lead_name: "Fictional 2", link }],
    },
    [`GET /v1/lead-desk/leads/${one.lead_id}`]: {
      lead: { lead_id: one.lead_id },
      phone: "+919811100110",
      can_edit: true,
      sales: { ...sales, links: [] },
    },
    [`POST /v1/lead-desk/razorpay/leads/${one.lead_id}/links`]: {
      link_id: "plink_2",
      url: "https://pay.example/two",
      message: "",
      sales: {
        ...sales,
        links: [{ ...link, link_id: "plink_2", amount: 1181 }],
      },
    },
  };
  const sent = server(answers);
  await show();
  const list = () => host.querySelector('[aria-label="Payment links"]');
  expect(list()!.textContent).toContain("₹700 asked, not paid yet");
  await press("money_first_open");
  await press("money_person_link");
  await act(async () => new Promise((done) => setTimeout(done, 0)));
  // Whole rupees, for what is due.
  const [amount, words] = document.querySelectorAll<HTMLInputElement>(
    "dialog[open] form input",
  );
  expect([amount.value, words.value]).toEqual(["1,181", "Second part"]);
  await press("lead_pay_make");
  expect(sent[0].body).toMatchObject({ amount: 1181, words: "Second part" });
  await act(async () => root.render(null));

  act(() => root.unmount());
  root = createRoot(host);
  phone.iPhone = true;
  await show();
  expect(list()).toBeNull();
  await press("money_first_open");
  expect(
    document.querySelector('[data-sx-feature="money_person_link"]'),
  ).toBeNull();
  await act(async () => root.render(null));
});

it("no payment link until Razorpay is connected", async () => {
  const one = row(1);
  server({
    "GET ": page([one]),
    "GET /settings": { ...SETUP, pay_link: false },
    [`GET /${one.lead_id}`]: person(one),
  });
  await show();
  await press("money_first_open");
  expect(
    document.querySelector('[data-sx-feature="money_person_link"]'),
  ).toBeNull();
  await act(async () => root.render(null));
  expect(host.querySelector('[aria-label="Payment links"]')).toBeNull();
});

it("says which amount was read when an entry is changed, and reads it again after a no", async () => {
  const one = row(1);
  const answers: Record<string, unknown> = {
    "GET ": page([one]),
    "GET /settings": SETUP,
    [`GET /${one.lead_id}`]: person(one),
  };
  const sent = server(answers);
  const fetched = globalThis.fetch;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const answer = await fetched(url, init);
    return init.method === "PUT"
      ? new Response(JSON.stringify({ detail: "This entry was changed." }), {
          status: 409,
        })
      : answer;
  });
  await show();
  await press("money_first_open");
  await press("money_person_due");
  answers[`GET /${one.lead_id}`] = person({ ...one, left: 4000 });
  const amount = () =>
    document.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!;
  expect(amount().value).toBe("5,000");
  await act(async () => amount().form!.requestSubmit());
  expect(sent[0].body).toMatchObject({
    amount: 5000,
    seen_amount: 5000,
    seen_due: one.due,
  });
  expect(amount().value).toBe("4,000");
});

it("stays open after a change when the lead it was opened by was merged", async () => {
  const one = row(1);
  const kept = person({ ...one, lead_id: row(2).lead_id });
  server({
    "GET ": page([one]),
    "GET /settings": SETUP,
    [`GET /${one.lead_id}`]: kept,
    [`POST /${row(2).lead_id}/paid`]: { ...kept, dues: [] },
  });
  await show();
  await press("money_first_open");
  await press("money_person_paid");
  const save = document.querySelector<HTMLButtonElement>(
    '[data-sx-feature="money_paid_save"]',
  )!;
  await act(async () => save.form!.requestSubmit());
  expect(
    document.querySelector('[data-sx-feature="money_person_paid"]'),
  ).not.toBeNull();
});

it("says which money of theirs is not asked for", async () => {
  const one = row(1);
  const note = "₹700 more is on a merged lead in the Bin.";
  server({
    "GET ": page([one]),
    "GET /settings": SETUP,
    [`GET /${one.lead_id}`]: { ...person(one), note },
  });
  await show();
  await press("money_first_open");
  expect(document.body.textContent).toContain(note);
});

it("marks a part paid, and never more than is left", async () => {
  const one = row(1);
  const sent = server({
    "GET ": page([one]),
    "GET /settings": SETUP,
    [`GET /${one.lead_id}`]: person(one),
    [`POST /${one.lead_id}/paid`]: person({ ...one, left: 3000 }),
  });
  await show();
  await press("money_first_open");
  await press("money_person_paid");
  const input = document.querySelector<HTMLInputElement>(
    'input[inputmode="decimal"]',
  )!;
  const type = (text: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const save = () =>
    document.querySelector<HTMLButtonElement>(
      '[data-sx-feature="money_paid_save"]',
    )!;
  expect(input.value).toBe("5,000");
  await type("6000");
  expect(save().disabled).toBe(true);
  expect(document.body.textContent).toContain("Only ₹5,000 is left");
  await type("2,000");
  expect(document.body.textContent).toContain("₹3,000 stays to be paid");
  await act(async () => save().form!.requestSubmit());
  expect(sent[0].body).toMatchObject({
    amount: 2000,
    how: "upi",
    seen_left: 5000,
  });
});

it("starts a company with nothing on its list", async () => {
  server({ "GET ": page([]), "GET /settings": SETUP });
  await show();
  expect(host.textContent).toContain("Who still has to pay you?");
  await press("money_empty_add");
  expect(
    document.querySelector('[data-sx-feature="money_add_list"]'),
  ).not.toBeNull();
});

/** The nth try answers with this status, or not at all (0). */
function flaky(
  at: string,
  statuses: number[],
  answers: Record<string, unknown>,
) {
  const sent = server(answers);
  const good = globalThis.fetch;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const reply = await good(url, init);
      const here = `${init.method ?? "GET"} ${String(url).replace("/v1/lead-desk/money", "").split("?")[0]}`;
      const status = here === at ? statuses.shift() : undefined;
      if (status === 0) throw new TypeError("network");
      return status
        ? new Response(JSON.stringify({ detail: "No." }), { status })
        : reply;
    }),
  );
  return sent;
}

it("does the same payment once when the answer was lost, and again after a no", async () => {
  const one = row(1);
  const sent = flaky(`POST /${one.lead_id}/paid`, [0, 502, 422, 409], {
    "GET ": page([one]),
    "GET /settings": SETUP,
    [`GET /${one.lead_id}`]: person(one),
    [`POST /${one.lead_id}/paid`]: person({ ...one, left: 0 }),
  });
  await show();
  await press("money_first_open");
  await press("money_person_paid");
  const save = () =>
    act(async () =>
      document
        .querySelector<HTMLButtonElement>(
          '[data-sx-feature="money_paid_save"]',
        )!
        .form!.requestSubmit(),
    );
  for (let n = 0; n < 4; n += 1) await save();
  const marks = sent.map(({ body }) => body.command_id);
  expect(marks).toHaveLength(4);
  // Lost twice: the same request. Refused: the next try is a new one.
  expect(marks[1]).toBe(marks[0]);
  expect(marks[2]).toBe(marks[0]);
  expect(marks[3]).not.toBe(marks[0]);
});

it("reads the customer again after a teammate's payment, and an old answer never comes over a new one", async () => {
  const one = row(1);
  const at = `/${one.lead_id}`;
  const pay = (pay_id: string, amount: number) => ({
    ...{ pay_id, amount, how: "upi", by: null, at: new Date().toISOString() },
    ...{ undone_by: null, undone_at: null },
  });
  let mark = "";
  const reads: ((left: number) => void)[] = [];
  const undone: string[] = [];
  let refused = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const path = String(url).replace("/v1/lead-desk/money", "");
      const say = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), { status });
      if (path === "") return say(page([one]));
      if (path === "/settings") return say(SETUP);
      if (path === at)
        return new Promise<Response>((answer) =>
          reads.push((left) => answer(say(person({ ...one, left })))),
        );
      if (path.endsWith("/undo")) {
        undone.push(path);
        return say(person(one));
      }
      // What else the page asks for (commission, payment links) is not there.
      if (path !== `${at}/paid`) return say({}, 404);
      if (!refused) {
        refused = true;
        return say({ detail: "Somebody changed this meanwhile." }, 409);
      }
      mark = JSON.parse(String(init.body)).command_id.replaceAll("-", "");
      return say({
        ...person({ ...one, left: 0 }),
        pays: [pay("a teammate's", 1), pay(mark, 1000)],
      });
    }),
  );
  await show();
  await press("money_first_open");
  await act(async () => reads[0](5000));
  await press("money_person_paid");
  const save = () =>
    act(async () =>
      document
        .querySelector<HTMLButtonElement>(
          '[data-sx-feature="money_paid_save"]',
        )!
        .form!.requestSubmit(),
    );
  await save();
  expect(reads).toHaveLength(2); // asked again
  await save();
  const last = notify.mock.lastCall![0];
  await act(async () => last.action.run());
  expect(undone).toEqual([`${at}/paid/${mark}/undo`]);
  await press("money_first_open");
  expect(reads).toHaveLength(3);
  await act(async () => reads[1](4321)); // late: from before the payment
  expect(document.body.textContent).not.toContain("₹4,321");
  await act(async () => reads[2](1000));
  expect(document.body.textContent).toContain("₹1,000");
});

it("puts a UPI address on top of another change of the settings, and takes it off", async () => {
  const later = { ...SETUP, revision: 7 };
  const answers = {
    "GET ": page([row(1)]),
    "GET /settings": SETUP,
    "PUT /settings": { ...later, revision: 8, upi: null, payee: null },
  };
  const sent = flaky("PUT /settings", [409], answers);
  await show();
  await press("money_page_settings");
  answers["GET /settings"] = later;
  const input = document.querySelector<HTMLInputElement>(
    'input[placeholder="yourshop@bank"]',
  )!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, "");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const save = document.querySelector<HTMLButtonElement>(
    '[data-sx-feature="money_upi_save"]',
  )!;
  expect(save.textContent).toBe("Take it off");
  await act(async () => save.form!.requestSubmit());
  expect(sent.map(({ body }) => body.expected_revision)).toEqual([1, 7]);
  expect(sent[1].body).toMatchObject({ upi: null, payee: null });
});

it("says that a big amount is past what one UPI payment can do", async () => {
  const one = row(1, { left: 120_000.5 });
  server({
    "GET ": page([one]),
    "GET /settings": SETUP,
    [`GET /${one.lead_id}`]: person(one),
  });
  await show();
  await press("money_first_open");
  await press("money_person_qr");
  expect(
    document.querySelector("[data-qr]")!.getAttribute("data-qr"),
  ).toContain("am=120000.50");
  expect(document.body.textContent).toContain("Many banks stop UPI at ₹1 lakh");
  expect(document.body.textContent).not.toContain("Any UPI app can pay it");
});

it("goes from a step back to the person by the phone's own Back", async () => {
  const one = row(1);
  server({
    "GET ": page([one]),
    "GET /settings": SETUP,
    [`GET /${one.lead_id}`]: person(one),
  });
  await show();
  await press("money_first_open");
  await press("money_person_paid");
  expect(
    document.querySelector('[data-sx-feature="money_paid_save"]'),
  ).not.toBeNull();
  await act(async () => {
    window.history.replaceState({ sxOverlayDepth: 1 }, "");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  expect(
    document.querySelector('[data-sx-feature="money_paid_save"]'),
  ).toBeNull();
  expect(
    document.querySelector('[data-sx-feature="money_person_paid"]'),
  ).not.toBeNull();
});

it("leads to commission only where it is on, and never in the iPhone app", async () => {
  const door = () =>
    host.querySelector('[data-sx-feature="money_page_commission"]');
  const answers: Record<string, unknown> = {
    "GET ": page([row(1)]),
    "GET /settings": SETUP,
    "GET /commission": { on: false, can_set: true },
  };
  server(answers);
  await show();
  expect(door()).toBeNull();
  // The owner's way in, before it is on, stands in the settings.
  await press("money_page_settings");
  expect(
    document.querySelector('[data-sx-feature="money_settings_commission"]'),
  ).not.toBeNull();
  act(() => root.unmount());
  answers["GET /commission"] = { on: true, can_set: false };
  root = createRoot(host);
  await show();
  expect(door()?.getAttribute("href")).toBe("/leads/money/commission");
  act(() => root.unmount());
  phone.iPhone = true;
  root = createRoot(host);
  await show();
  expect(door()).toBeNull();
});

const SAME = {
  pay_id: "pay-1",
  amount: 4000,
  typed_at: "2026-12-20T06:30:00Z",
  link_at: "2026-12-22T06:30:00Z",
};

it("asks once whether two payments of one amount are the same, beside what is left", async () => {
  const one = row(1, { left: 6000, same: [SAME] });
  const answers: Record<string, unknown> = {
    "GET ": page([one], { asks: [one] }),
    "GET /settings": SETUP,
    [`GET /${one.lead_id}`]: person(one),
    [`POST /${one.lead_id}/paid/pay-1/same`]: person(row(1, { left: 6000 })),
  };
  const sent = server(answers);
  await show();
  const asks = () => host.querySelector('[aria-label="One payment, or two?"]');
  expect(asks()!.textContent).toContain("Same ₹4,000?");
  expect(asks()!.textContent).toContain("₹6,000 left");
  // Nobody is asked for money while that is open.
  expect(firstToRemind([one])).toBeNull();
  expect(host.querySelector('[aria-label="Remind first"]')).toBeNull();
  answers["GET "] = page([row(1, { left: 6000 })], { asks: [] });
  await press("money_same_yes");
  await act(async () => new Promise((done) => setTimeout(done, 0)));
  expect(sent[0]).toMatchObject({
    at: `POST /${one.lead_id}/paid/pay-1/same`,
    body: { same: true },
  });
  expect(asks()).toBeNull();
});

it("asks it too where nothing is left, and by the reminder", async () => {
  const one = row(1, { left: 0, due: null, days_late: 0, same: [SAME] });
  server({
    "GET ": page([], { asks: [one] }),
    "GET /settings": SETUP,
  });
  await show();
  expect(host.textContent).toContain("Same ₹4,000?");
  expect(host.textContent).toContain("Nothing left");
  act(() => root.unmount());
  root = createRoot(host);

  const two = row(2, { same: [SAME] });
  const sent = server({
    "GET ": page([two]),
    "GET /settings": SETUP,
    [`GET /${two.lead_id}`]: person(two),
    [`GET /${two.lead_id}/remind`]: ASK,
    [`POST /${two.lead_id}/paid/pay-1/same`]: person(row(2, { left: 1000 })),
  });
  await act(async () =>
    root.render(<MoneyView initialLead={two.lead_id} me={null} />),
  );
  await press("money_person_remind");
  const sheet = () => document.querySelector("dialog[open]")!.textContent;
  expect(sheet()).toContain("Same ₹4,000?");
  await press("money_same_no");
  expect(sent[0].body).toMatchObject({ same: false });
  expect(sheet()).not.toContain("Same ₹4,000?");
  await act(async () => root.render(null));
});

it("shows a payment for a lead in the Bin or deleted, with no page to open", async () => {
  const link = {
    link_id: "plink_1",
    url: "",
    amount: 700,
    words: "Two lamps",
    state: "paid",
    paid: 700,
    back: 0,
    made_at: null,
    paid_at: "2026-12-22T06:30:00Z",
    ends_at: null,
    test: false,
    by_name: null,
  };
  server({
    "GET ": page([row(1)]),
    "GET /settings": { ...SETUP, pay_link: true },
    "GET /v1/lead-desk/razorpay": {
      account: {},
      links: [
        { lead_id: "a", lead_name: "Fictional 2", place: "bin", link },
        {
          lead_id: "b",
          lead_name: "",
          place: "gone",
          link: {
            ...link,
            link_id: "plink_2",
            other: [{ amount: "USD 25.00", back: false }],
          },
        },
      ],
    },
  });
  await show();
  const list = host.querySelector('[aria-label="Payment links"]')!;
  expect(list.textContent).toContain("In the Bin");
  expect(list.textContent).toContain("Lead was deleted");
  expect(list.textContent).toContain("USD 25.00 paid, not counted");
  expect(list.querySelector('[data-sx-feature="money_link_open"]')).toBeNull();
});

const typeIn = (input: HTMLInputElement, text: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const later = (ms = 20) =>
  act(async () => {
    await new Promise((done) => setTimeout(done, ms));
  });
const paidField = () =>
  document.querySelector<HTMLInputElement>(
    'dialog[open] input[inputmode="decimal"]',
  );
/** What is sent with a body waits until it is answered by hand. */
function slow(answers: Record<string, unknown>) {
  server(answers);
  const reads = globalThis.fetch;
  const waiting: ((body: unknown) => Promise<void>)[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init: RequestInit = {}) =>
      init.method === "POST"
        ? new Promise<Response>((done) =>
            waiting.push(async (body) => {
              done(new Response(JSON.stringify(body), { status: 200 }));
              await later();
              await later(400); // a sheet that closes has slid away by then
            }),
          )
        : reads(url, init),
    ),
  );
  return waiting;
}
const closeSheet = async () => {
  await act(async () =>
    document
      .querySelector<HTMLButtonElement>(
        'dialog[open] button[aria-label="Close"]',
      )!
      .click(),
  );
  await later();
};

it.each([3000, 0])(
  "leaves another customer's sheet alone when a slow answer comes, %i left",
  async (left) => {
    const [one, two] = [row(1), row(2)];
    const waiting = slow({
      "GET ": page([one, two]),
      "GET /settings": SETUP,
      [`GET /${one.lead_id}`]: person(one),
      [`GET /${two.lead_id}`]: person(two),
    });
    await show();
    await press("money_first_open");
    await press("money_person_paid");
    await act(async () => paidField()!.form!.requestSubmit());
    await closeSheet();
    await act(async () =>
      [...host.querySelectorAll("button")]
        .find((item) => item.textContent?.includes("Fictional 2"))!
        .click(),
    );
    await press("money_person_paid");
    await typeIn(paidField()!, "1,234");
    await waiting[0](person({ ...one, left }));
    expect(paidField()?.value).toBe("1,234");
  },
);

it("leaves a form opened anew alone when the one before is added late", async () => {
  const one = row(1);
  const waiting = slow({
    "GET ": page([one], { can_manage: false }),
    "GET /settings": SETUP,
  });
  await show();
  const name = () =>
    document.querySelector<HTMLInputElement>(
      'dialog[open] input[placeholder="Joshi Dairy"]',
    );
  await press("money_page_add");
  await typeIn(name()!, "Fictional Asha");
  await typeIn(paidField()!, "900");
  await act(async () => name()!.form!.requestSubmit());
  await closeSheet();
  await press("money_page_add");
  await typeIn(name()!, "Fictional Ravi");
  await waiting[0](person(one));
  expect(name()?.value).toBe("Fictional Ravi");
});

it("shows the person again when the entry being changed was removed by somebody", async () => {
  const one = row(1);
  const answers: Record<string, unknown> = {
    "GET ": page([one]),
    "GET /settings": SETUP,
    [`GET /${one.lead_id}`]: person(one),
    [`PUT /${one.lead_id}/dues/due-1`]: {},
  };
  server(answers);
  const good = globalThis.fetch;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      if (!init.method || init.method === "GET") return good(url, init);
      answers[`GET /${one.lead_id}`] = { ...person(one), dues: [] };
      return new Response(
        JSON.stringify({ detail: "That entry was taken off." }),
        { status: 409 },
      );
    }),
  );
  await show();
  await press("money_first_open");
  await press("money_person_due");
  await act(async () => paidField()!.form!.requestSubmit());
  await later();
  expect(
    document.querySelector('[data-sx-feature="money_due_save"]'),
  ).toBeNull();
  expect(
    document.querySelector('[data-sx-feature="money_person_paid"]'),
  ).not.toBeNull();
});

it("knows its own UPI address when only the answer to saving it was lost", async () => {
  let kept: Record<string, unknown> = { ...SETUP, upi: null, payee: null };
  const answers: Record<string, unknown> = {
    "GET ": page([row(1)]),
    "GET /settings": kept,
  };
  server(answers);
  const good = globalThis.fetch;
  const puts: number[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      if (init.method !== "PUT") return good(url, init);
      const { expected_revision, ...next } = JSON.parse(String(init.body));
      puts.push(expected_revision);
      if (expected_revision !== kept.revision)
        return new Response(JSON.stringify({ detail: "Someone changed it." }), {
          status: 409,
        });
      kept = { ...kept, ...next, revision: 2 };
      answers["GET /settings"] = kept;
      throw new TypeError("network");
    }),
  );
  await show();
  await press("money_page_settings");
  const field = () =>
    document.querySelector<HTMLInputElement>(
      'input[placeholder="yourshop@bank"]',
    )!;
  await typeIn(field(), "shop@okbank");
  const save = async () => {
    await act(async () => field().form!.requestSubmit());
    await later();
  };
  await save();
  notify.mockClear();
  await save();
  expect(notify).not.toHaveBeenCalled();
  expect(puts).toEqual([1, 1]);
  expect(field().value).toBe("shop@okbank");
  expect(
    document.querySelector<HTMLButtonElement>(
      '[data-sx-feature="money_upi_save"]',
    )?.disabled ?? true,
  ).toBe(true);
});

it("says what is missing while reminders are on and WhatsApp can't send", async () => {
  const words = "Connect your company’s WhatsApp first";
  for (const [whatsapp, said] of [
    ["no_number", true],
    ["ready", false],
  ] as const) {
    server({
      "GET ": page([row(1)]),
      "GET /settings": { ...SETUP, ladder: true, whatsapp },
    });
    await show();
    await press("money_page_settings");
    expect(document.body.textContent).toContain("3 days late");
    expect(document.body.textContent!.includes(words)).toBe(said);
    act(() => root.unmount());
    root = createRoot(host);
  }
});

it("offers to try again when a language or the sold list didn't load", async () => {
  const one = row(1);
  const answers: Record<string, unknown> = {
    "GET ": page([one], { sold: 1 }),
    "GET /settings": SETUP,
    [`GET /${one.lead_id}`]: person(one),
    [`GET /${one.lead_id}/remind`]: ASK,
  };
  server(answers);
  await show();
  await press("money_first_open");
  await press("money_person_remind");
  delete answers[`GET /${one.lead_id}/remind`];
  await act(async () =>
    [...document.querySelectorAll<HTMLElement>("dialog[open] button")]
      .find((item) => item.textContent === "मराठी")!
      .click(),
  );
  answers[`GET /${one.lead_id}/remind`] = { ...ASK, text: "नमस्कार" };
  await press("money_remind_retry");
  expect(document.body.textContent).toContain("नमस्कार");
  await closeSheet();
  await press("money_page_add");
  await press("money_add_sold");
  answers["GET /sold"] = { leads: [] };
  await press("money_add_sold_retry");
  expect(document.body.textContent).toContain(
    "Every sale has its amount already.",
  );
});
